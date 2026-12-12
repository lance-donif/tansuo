import { caseKey, isScheduledFull } from "./identity.ts";
import { loadActiveLibraryCases } from "./library.ts";
import type {
  CandidateNode,
  GraphCaseStatus,
  GraphEdge,
  GraphEdgeStatus,
  GraphJson,
  GraphNode,
  GraphNodeStatus,
  NodeDefinition,
  NodesYaml,
  SummaryCaseResult,
  SummaryJson,
} from "./schemas.ts";

function normalizePathSegments(pathname: string): string {
  const segments = pathname
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      if (/^\d+$/.test(seg)) {
        return ":id";
      }
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
        return ":id";
      }
      return seg;
    });
  return `/${segments.join("/")}`;
}

function filterAllowedQuery(search: string, allowQueryKeys?: string[]): string {
  if (!search || !allowQueryKeys || allowQueryKeys.length === 0) {
    return "";
  }
  const allowSet = new Set(allowQueryKeys);
  const rawQuery = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(rawQuery);
  const kept: Array<[string, string]> = [];
  for (const [key, value] of params.entries()) {
    if (allowSet.has(key)) {
      kept.push([key, value]);
    }
  }
  if (kept.length === 0) {
    return "";
  }
  kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const out = new URLSearchParams();
  for (const [k, v] of kept) {
    out.append(k, v);
  }
  return `?${out.toString()}`;
}

function normalizeHashRoute(rawHash: string, allowQueryKeys?: string[]): string {
  if (!rawHash || rawHash === "#") {
    return "";
  }
  const withoutSharp = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!withoutSharp) {
    return "";
  }
  const qIndex = withoutSharp.indexOf("?");
  const hashPathRaw = qIndex >= 0 ? withoutSharp.slice(0, qIndex) : withoutSharp;
  const hashQueryRaw = qIndex >= 0 ? withoutSharp.slice(qIndex) : "";

  const normalizedHashPath = hashPathRaw.startsWith("/")
    ? normalizePathSegments(hashPathRaw)
    : hashPathRaw;
  const normalizedHashQuery = filterAllowedQuery(hashQueryRaw, allowQueryKeys);
  return `#${normalizedHashPath}${normalizedHashQuery}`;
}

/**
 * Normalizes a route URL or template:
 * - strips scheme/host/port
 * - strips non-whitelisted query parameters
 * - preserves SPA hash path (normalizing its segments too)
 * - replaces numeric and UUID path segments with `:id`
 */
export function normalizeRouteUrl(rawUrl: string, allowQueryKeys?: string[]): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://aitest.local");
  } catch {
    const qIdx = trimmed.indexOf("?");
    const base = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
    return normalizePathSegments(base);
  }

  const normalizedPath = normalizePathSegments(parsed.pathname);
  const normalizedQuery = filterAllowedQuery(parsed.search, allowQueryKeys);
  const normalizedHash = normalizeHashRoute(parsed.hash, allowQueryKeys);

  return `${normalizedPath}${normalizedQuery}${normalizedHash}`;
}

function extractQueryKeysFromTemplate(templateUrl: string): string[] {
  const keys = new Set<string>();
  const qMatches = templateUrl.matchAll(/\?([^#]+)/g);
  for (const match of qMatches) {
    const params = new URLSearchParams(match[1]);
    for (const key of params.keys()) {
      keys.add(key);
    }
  }
  return Array.from(keys);
}

function splitPathAndQuery(part: string): { path: string; query: string } {
  const qIdx = part.indexOf("?");
  if (qIdx < 0) {
    return { path: part, query: "" };
  }
  return { path: part.slice(0, qIdx), query: part.slice(qIdx) };
}

function pathPatternMatches(templatePath: string, actualPath: string): boolean {
  if (templatePath === actualPath) {
    return true;
  }
  const tmplSegs = templatePath.split("/").filter(Boolean);
  const actSegs = actualPath.split("/").filter(Boolean);

  for (let i = 0; i < tmplSegs.length; i++) {
    const tmplSeg = tmplSegs[i];
    if (tmplSeg === "*") {
      return true;
    }
    if (i >= actSegs.length) {
      return false;
    }
    const actSeg = actSegs[i];
    if (tmplSeg.startsWith(":")) {
      if (!actSeg) return false;
      continue;
    }
    if (tmplSeg !== actSeg) {
      return false;
    }
  }
  return tmplSegs.length === actSegs.length;
}

function routeTemplateMatches(templateRaw: string, targetRaw: string): boolean {
  const allowKeys = extractQueryKeysFromTemplate(templateRaw);
  const normTmpl = normalizeRouteUrl(templateRaw, allowKeys);
  const normTarget = normalizeRouteUrl(targetRaw, allowKeys);

  const [tmplMain, tmplHash = ""] = normTmpl.split("#", 2);
  const [actMain, actHash = ""] = normTarget.split("#", 2);

  const tmplMainParts = splitPathAndQuery(tmplMain);
  const actMainParts = splitPathAndQuery(actMain);
  if (!pathPatternMatches(tmplMainParts.path, actMainParts.path)) {
    return false;
  }
  if (tmplMainParts.query && tmplMainParts.query !== actMainParts.query) {
    return false;
  }

  if (tmplHash) {
    const tmplHashParts = splitPathAndQuery(tmplHash);
    const actHashParts = splitPathAndQuery(actHash);
    if (!pathPatternMatches(tmplHashParts.path, actHashParts.path)) {
      return false;
    }
    if (tmplHashParts.query && tmplHashParts.query !== actHashParts.query) {
      return false;
    }
  } else if (actHash) {
    return false;
  }

  return true;
}

/**
 * Matches `urlPath` against registered node route templates in `nodesYaml`:
 * checks `<project>.*` nodes first, then falls back to `shared.*` nodes.
 */
export function matchNodeRoute(
  project: string,
  urlPath: string,
  nodesYaml: NodesYaml,
): NodeDefinition | null {
  const projectPrefix = `${project}.`;
  const projectNodes = nodesYaml.nodes.filter((n) => n.id.startsWith(projectPrefix));
  for (const node of projectNodes) {
    if (node.routes.some((route) => routeTemplateMatches(route, urlPath))) {
      return node;
    }
  }

  const sharedNodes = nodesYaml.nodes.filter((n) => n.id.startsWith("shared."));
  for (const node of sharedNodes) {
    if (node.routes.some((route) => routeTemplateMatches(route, urlPath))) {
      return node;
    }
  }

  return null;
}

function edgeKey(fromNode: string, toNode: string): string {
  return `${fromNode}\0${toNode}`;
}

function parseEdgeKey(key: string): [string, string] {
  const idx = key.indexOf("\0");
  return [key.slice(0, idx), key.slice(idx + 1)];
}

/**
 * Rebuilds `graph.json` from active cases in `libraryDir`, historical `full` summaries,
 * and registered `nodesYaml`. Coverage denominator only counts registered nodes.
 */
export function buildBusinessGraph(
  libraryDir: string,
  fullSummaries: SummaryJson[],
  nodesYaml: NodesYaml,
  sourceRunId: string | null = null,
): GraphJson {
  const activeCases = loadActiveLibraryCases(libraryDir);
  const activeCaseMap = new Map(activeCases.map((c) => [caseKey(c.project, c.case_id), c]));

  const sortedFull = fullSummaries
    .filter((s) => isScheduledFull(s))
    .slice()
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));

  let latestIdx = -1;
  if (sortedFull.length > 0) {
    if (sourceRunId) {
      const idx = sortedFull.findIndex((s) => s.run_id === sourceRunId);
      latestIdx = idx >= 0 ? idx : sortedFull.length - 1;
    } else {
      latestIdx = sortedFull.length - 1;
    }
  }

  const effectiveRuns = latestIdx >= 0 ? sortedFull.slice(0, latestIdx + 1) : [];
  const latestSummary = effectiveRuns.length > 0 ? effectiveRuns[effectiveRuns.length - 1] : null;
  const resolvedSourceRunId = latestSummary?.run_id ?? null;

  const summaryCaseMaps = effectiveRuns.map(
    (run) => new Map<string, SummaryCaseResult>(run.cases.map((c) => [caseKey(c.project, c.case_id), c])),
  );

  // Registered node index + alias mapping
  const nodeById = new Map<string, NodeDefinition>();
  const aliasToNodeId = new Map<string, string>();
  for (const node of nodesYaml.nodes) {
    nodeById.set(node.id, node);
    for (const alias of node.aliases ?? []) {
      aliasToNodeId.set(alias, node.id);
    }
  }

  const resolveRegisteredNodeId = (rawNodeId: string): string | null => {
    if (nodeById.has(rawNodeId)) return rawNodeId;
    return aliasToNodeId.get(rawNodeId) ?? null;
  };

  // Compute per-case status
  const caseStatusById = new Map<string, GraphCaseStatus>();
  for (const libCase of activeCases) {
    const latestMap = summaryCaseMaps.length > 0 ? summaryCaseMaps[summaryCaseMaps.length - 1] : null;
    const latestRes = latestMap?.get(caseKey(libCase.project, libCase.case_id));

    if (!latestRes) {
      caseStatusById.set(caseKey(libCase.project, libCase.case_id), {
        case_id: libCase.case_id,
        title: libCase.yaml.title,
        status: "pending",
        has_failure_flag: false,
      });
      continue;
    }

    if (latestRes.result === "passed") {
      caseStatusById.set(caseKey(libCase.project, libCase.case_id), {
        case_id: libCase.case_id,
        title: libCase.yaml.title,
        status: "verified",
        has_failure_flag: false,
        last_result: "passed",
      });
      continue;
    }

    if (
      latestRes.category === "locator_drift" ||
      latestRes.category === "requirement_changed"
    ) {
      caseStatusById.set(caseKey(libCase.project, libCase.case_id), {
        case_id: libCase.case_id,
        title: libCase.yaml.title,
        status: "pending",
        has_failure_flag: false,
        last_result: "failed",
        last_category: latestRes.category,
      });
      continue;
    }

    // suspected_bug / env_error: look back to most recent non-bug/non-env full result
    let priorStatus: "verified" | "pending" = "pending";
    for (let i = summaryCaseMaps.length - 2; i >= 0; i--) {
      const prev = summaryCaseMaps[i]?.get(caseKey(libCase.project, libCase.case_id));
      if (!prev) continue;
      if (prev.result === "passed") {
        priorStatus = "verified";
        break;
      }
      if (prev.category === "locator_drift" || prev.category === "requirement_changed") {
        priorStatus = "pending";
        break;
      }
    }

    caseStatusById.set(caseKey(libCase.project, libCase.case_id), {
      case_id: libCase.case_id,
      title: libCase.yaml.title,
      status: priorStatus,
      has_failure_flag: true,
      last_result: "failed",
      ...(latestRes.category ? { last_category: latestRes.category } : {}),
    });
  }

  // Build registered nodes & coverage
  const mounted = new Map<string, GraphCaseStatus[]>();
  for (const c of activeCases) {
    const node = resolveRegisteredNodeId(c.yaml.node);
    if (!node) continue;
    const group = mounted.get(node) ?? [];
    group.push(caseStatusById.get(caseKey(c.project, c.case_id))!);
    mounted.set(node, group);
  }
  const graphNodes: GraphNode[] = nodesYaml.nodes.map((nodeDef) => {
    const project = nodeDef.id.split(".")[0] ?? "";
    const mountedCases = mounted.get(nodeDef.id) ?? [];

    let nodeStatus: GraphNodeStatus = "empty";
    if (mountedCases.length > 0) {
      const allPassedLatest =
        latestSummary !== null &&
        mountedCases.every((c) => c.last_result === "passed" && !c.has_failure_flag);
      nodeStatus = allPassedLatest ? "verified" : "pending";
    }

    return {
      id: nodeDef.id,
      project,
      registered: true,
      status: nodeStatus,
      has_failure_flag: mountedCases.some((c) => c.has_failure_flag),
      cases: mountedCases,
    };
  });

  const verifiedNodes = graphNodes.filter((n) => n.status === "verified").length;
  const totalRegisteredNodes = nodesYaml.nodes.length;
  const coverageRate = totalRegisteredNodes === 0 ? 0 : verifiedNodes / totalRegisteredNodes;

  // Candidate nodes & per-(runIndex, case_id) traversed edges
  const candidateMap = new Map<string, { url_pattern: string; project: string; cases: Set<string> }>();
  const runCaseEdges = new Map<number, Map<string, Set<string>>>();

  const routeCache = new Map<string, NodeDefinition | null>();
  for (let runIdx = 0; runIdx < effectiveRuns.length; runIdx++) {
    const run = effectiveRuns[runIdx];
    const caseEdgeMap = new Map<string, Set<string>>();
    runCaseEdges.set(runIdx, caseEdgeMap);

    for (const caseRes of run.cases) {
      const visitedNodes: string[] = [];
      for (const navUrl of caseRes.navigations) {
        const key = JSON.stringify([caseRes.project, navUrl]);
        if (!routeCache.has(key)) routeCache.set(key, matchNodeRoute(caseRes.project, navUrl, nodesYaml));
        const matched = routeCache.get(key);
        if (matched) {
          visitedNodes.push(matched.id);
        } else {
          const urlPattern = normalizeRouteUrl(navUrl);
          const candKey = `${caseRes.project}\0${urlPattern}`;
          let cand = candidateMap.get(candKey);
          if (!cand) {
            cand = { url_pattern: urlPattern, project: caseRes.project, cases: new Set() };
            candidateMap.set(candKey, cand);
          }
          cand.cases.add(caseRes.case_id);
        }
      }

      const edgesForCase = new Set<string>();
      for (let i = 1; i < visitedNodes.length; i++) {
        const fromNode = visitedNodes[i - 1];
        const toNode = visitedNodes[i];
        if (fromNode !== toNode) {
          edgesForCase.add(edgeKey(fromNode, toNode));
        }
      }
      caseEdgeMap.set(caseKey(caseRes.project, caseRes.case_id), edgesForCase);
    }
  }

  // Merge active edges from each active case's latest passed full run + current full run
  const activeEdgeCases = new Map<string, Set<string>>();
  for (const libCase of activeCases) {
    let lastPassedIdx = -1;
    for (let i = summaryCaseMaps.length - 1; i >= 0; i--) {
      if (summaryCaseMaps[i]?.get(caseKey(libCase.project, libCase.case_id))?.result === "passed") {
        lastPassedIdx = i;
        break;
      }
    }

    const indicesToMerge = new Set<number>();
    if (lastPassedIdx >= 0) {
      indicesToMerge.add(lastPassedIdx);
    }
    if (effectiveRuns.length > 0) {
      indicesToMerge.add(effectiveRuns.length - 1);
    }

    for (const idx of indicesToMerge) {
      const edges = runCaseEdges.get(idx)?.get(caseKey(libCase.project, libCase.case_id));
      if (!edges) continue;
      for (const ek of edges) {
        let set = activeEdgeCases.get(ek);
        if (!set) {
          set = new Set();
          activeEdgeCases.set(ek, set);
        }
        set.add(caseKey(libCase.project, libCase.case_id));
      }
    }
  }

  const excludedSet = new Set(
    (nodesYaml.excluded_edges ?? []).map(([from, to]) => edgeKey(from, to)),
  );

  const graphEdges: GraphEdge[] = [];
  const sortedEdgeKeys = Array.from(activeEdgeCases.keys()).sort((a, b) => a.localeCompare(b));

  for (const ek of sortedEdgeKeys) {
    const [fromNode, toNode] = parseEdgeKey(ek);
    const caseIds = Array.from(activeEdgeCases.get(ek) ?? [])
      .filter((id) => activeCaseMap.has(id))
      .sort((a, b) => a.localeCompare(b));

    if (caseIds.length === 0) {
      continue;
    }

    if (excludedSet.has(ek)) {
      graphEdges.push({
        from_node: fromNode,
        to_node: toNode,
        status: "excluded",
        has_failure_flag: false,
        case_ids: caseIds,
      });
      continue;
    }

    let edgeStatus: GraphEdgeStatus = "pending";
    let hasFailureFlag = false;

    if (summaryCaseMaps.length > 0) {
      const latestIdxPos = summaryCaseMaps.length - 1;
      const latestMap = summaryCaseMaps[latestIdxPos];
      const latestEdgeMap = runCaseEdges.get(latestIdxPos);

      const results = caseIds.map((id) => latestMap.get(id));
      const hasDriftOrReqChange = results.some(
        (r) =>
          r?.result === "failed" &&
          (r.category === "locator_drift" || r.category === "requirement_changed"),
      );

      if (hasDriftOrReqChange) {
        edgeStatus = "pending";
        hasFailureFlag = false;
      } else if (
        results.every((r) => r?.result === "passed") &&
        caseIds.every((id) => latestEdgeMap?.get(id)?.has(ek))
      ) {
        edgeStatus = "verified";
        hasFailureFlag = false;
      } else if (
        results.some(
          (r) =>
            r?.result === "failed" &&
            (r.category === "suspected_bug" || r.category === "env_error" || !r.category),
        )
      ) {
        hasFailureFlag = true;
        // Look back to most recent full run without bug/env failure on participating cases
        for (let i = summaryCaseMaps.length - 2; i >= 0; i--) {
          const prevMap = summaryCaseMaps[i];
          const prevEdgeMap = runCaseEdges.get(i);
          const prevResults = caseIds.map((id) => prevMap.get(id));
          const prevHasBugOrEnv = prevResults.some(
            (r) =>
              r?.result === "failed" &&
              (r.category === "suspected_bug" || r.category === "env_error"),
          );
          if (prevHasBugOrEnv) {
            continue;
          }
          if (
            prevResults.every((r) => r?.result === "passed") &&
            caseIds.every((id) => prevEdgeMap?.get(id)?.has(ek))
          ) {
            edgeStatus = "verified";
          } else {
            edgeStatus = "pending";
          }
          break;
        }
      }
    }

    graphEdges.push({
      from_node: fromNode,
      to_node: toNode,
      status: edgeStatus,
      has_failure_flag: hasFailureFlag,
      case_ids: caseIds,
    });
  }

  const candidateNodes: CandidateNode[] = Array.from(candidateMap.values())
    .map((entry) => ({
      url_pattern: entry.url_pattern,
      project: entry.project,
      seen_in_cases: Array.from(entry.cases).sort((a, b) => a.localeCompare(b)),
    }))
    .sort(
      (a, b) =>
        a.project.localeCompare(b.project) || a.url_pattern.localeCompare(b.url_pattern),
    );

  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    source_run_id: resolvedSourceRunId,
    coverage: {
      verified_nodes: verifiedNodes,
      total_registered_nodes: totalRegisteredNodes,
      rate: coverageRate,
    },
    nodes: graphNodes,
    edges: graphEdges,
    candidate_nodes: candidateNodes,
  };
}
