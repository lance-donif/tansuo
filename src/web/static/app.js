const doc = globalThis.document;
const win = globalThis.window;

const state = {
  overview: null,
  runs: [],
  cases: [],
  graph: null,
  activeTab: "overview",
};

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pct(rate) {
  if (typeof rate !== "number" || Number.isNaN(rate)) return "0.0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function showBanner(msg) {
  const el = doc.getElementById("status-banner");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

async function apiGet(url) {
  const res = await globalThis.fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${url})`);
  }
  return res.json();
}

function categoryPill(category, needsConfirm) {
  if (!category) return '<span class="pill pill-green">通过</span>';
  const confirmTag = needsConfirm ? "·待确认" : "";
  switch (category) {
    case "suspected_bug":
      return `<span class="pill pill-red">疑似缺陷${confirmTag}</span>`;
    case "locator_drift":
      return '<span class="pill pill-blue">页面已变需重录</span>';
    case "requirement_changed":
      return '<span class="pill pill-amber">需求变更</span>';
    default:
      return `<span class="pill pill-gray">环境问题${confirmTag}</span>`;
  }
}

function statusPill(status) {
  if (status === "verified" || status === "passed" || status === "completed") {
    return `<span class="pill pill-green">${esc(status)}</span>`;
  }
  if (status === "pending" || status === "aborted") {
    return `<span class="pill pill-amber">${esc(status)}</span>`;
  }
  if (status === "failed" || status === "confirmed_bug") {
    return `<span class="pill pill-red">${esc(status)}</span>`;
  }
  return `<span class="pill pill-gray">${esc(status)}</span>`;
}

function renderOverview(data) {
  state.overview = data;

  const modeSub = doc.getElementById("mode-subtitle");
  if (modeSub) {
    modeSub.textContent =
      data.mode === "server"
        ? `只读质量证据 · 内网执行端（已统计 ${data.metrics_scope.total_scheduled_full_runs} 次定时全库回放）`
        : `只读质量证据 · 本地模式（已统计 ${data.metrics_scope.total_scheduled_full_runs} 次定时全库回放）`;
  }

  const latest = data.latest_full_run;
  doc.getElementById("kpi-pass-rate").textContent = latest ? pct(latest.pass_rate) : "--";
  doc.getElementById("kpi-pass-denom").textContent = latest
    ? `分母：${latest.passed} / ${latest.total} 条活跃自动化用例（批次 ${latest.run_id}）`
    : "分母：暂无完成的定时全库回放";

  const scale = data.case_scale;
  doc.getElementById("kpi-case-count").textContent = String(scale.total_active_auto);
  doc.getElementById("kpi-case-meta").textContent =
    `活跃自动化 ${scale.total_active_auto} 条 · 手工用例 ${scale.total_manual} 条（不计入分母）`;

  doc.getElementById("kpi-saved-hours").textContent = `${data.saved_hours.hours} h`;
  doc.getElementById("kpi-saved-meta").textContent =
    `${data.saved_hours.total_executions} 条次 × ${data.saved_hours.minutes_per_case} 分钟/条（不含手动重跑）`;

  const def = data.defects;
  doc.getElementById("kpi-defect-count").textContent = String(def.total_cycles);
  doc.getElementById("kpi-defect-meta").textContent =
    `活跃 ${def.active_cycles} · 确认 ${def.confirmed_bug} · 误报 ${def.false_positive} · 待定级 ${def.pending_triage}`;

  const cov = data.coverage;
  doc.getElementById("kpi-node-coverage").textContent = pct(cov.rate);
  doc.getElementById("kpi-node-meta").textContent =
    `${cov.verified_nodes} / ${cov.total_registered_nodes} 已注册节点 · 候选 ${cov.candidate_nodes.length} 个`;

  renderTrendChart(data.trends);
  renderDistribution(scale, def);
  renderDefectCycles(def.cycles);
  renderCandidateNodes(cov.candidate_nodes);
  renderRerunsTable(data.reruns);
}

function renderTrendChart(trends) {
  const box = doc.getElementById("trend-chart");
  const legend = doc.getElementById("trend-legend");
  if (!box || !legend) return;

  if (!trends || trends.length === 0) {
    box.innerHTML = '<div class="muted">暂无已完成的定时全库回放记录</div>';
    legend.innerHTML = "";
    return;
  }

  box.innerHTML = trends
    .map((item) => {
      const total = Math.max(item.total, 1);
      const passH = (item.passed / total) * 100;
      const bugH = ((item.suspected_bug + item.suspected_bug_needs_confirm) / total) * 100;
      const driftH = (item.locator_drift / total) * 100;
      const envH = ((item.env_error + item.env_error_needs_confirm) / total) * 100;
      const reqH = (item.requirement_changed / total) * 100;
      const shortId = item.run_id.slice(-6);
      const title = `${item.run_id}\n通过 ${item.passed}/${item.total} (${pct(item.pass_rate)})`;

      return `<div class="trend-bar-col" title="${esc(title)}">
        <div class="trend-stack">
          <div class="seg-pass" style="height:${passH.toFixed(1)}%"></div>
          <div class="seg-bug" style="height:${bugH.toFixed(1)}%"></div>
          <div class="seg-drift" style="height:${driftH.toFixed(1)}%"></div>
          <div class="seg-env" style="height:${envH.toFixed(1)}%"></div>
          <div class="seg-req" style="height:${reqH.toFixed(1)}%"></div>
        </div>
        <span class="trend-tick">${esc(shortId)}</span>
      </div>`;
    })
    .join("");

  legend.innerHTML = `
    <span class="legend-item"><i class="legend-dot seg-pass"></i>通过</span>
    <span class="legend-item"><i class="legend-dot seg-bug"></i>疑似缺陷</span>
    <span class="legend-item"><i class="legend-dot seg-drift"></i>页面已变需重录</span>
    <span class="legend-item"><i class="legend-dot seg-env"></i>环境问题</span>
    <span class="legend-item"><i class="legend-dot seg-req"></i>需求变更</span>
  `;
}

function renderDistribution(scale, def) {
  const el = doc.getElementById("distribution-panel");
  if (!el) return;

  const projectItems = Object.entries(scale.by_project)
    .map(([proj, cnt]) => `<li><span>项目 ${esc(proj)}</span><strong>${cnt}</strong></li>`)
    .join("") || '<li><span class="muted">暂无项目数据</span><strong>0</strong></li>';

  const methodItems = Object.entries(scale.by_method)
    .map(([m, cnt]) => `<li><span>方法 ${esc(m)}</span><strong>${cnt}</strong></li>`)
    .join("");

  el.innerHTML = `
    <div>
      <h3 style="margin:0 0 8px;font-size:0.9rem;">用例分布（项目与设计方法）</h3>
      <ul class="stat-list">${projectItems}${methodItems}</ul>
    </div>
    <div>
      <h3 style="margin:0 0 8px;font-size:0.9rem;">缺陷定级与人工改判分布</h3>
      <ul class="stat-list">
        <li><span>P0 严重</span><strong>${def.by_severity.P0}</strong></li>
        <li><span>P1 重要</span><strong>${def.by_severity.P1}</strong></li>
        <li><span>P2 一般</span><strong>${def.by_severity.P2}</strong></li>
        <li><span>已确认缺陷</span><strong>${def.confirmed_bug}</strong></li>
        <li><span>已标误报</span><strong>${def.false_positive}</strong></li>
        <li><span>需求变更</span><strong>${def.requirement_changed}</strong></li>
        <li><span>待人工定级</span><strong>${def.pending_triage}</strong></li>
      </ul>
    </div>
  `;
}

function renderDefectCycles(cycles) {
  const el = doc.getElementById("defect-cycles-table");
  if (!el) return;
  if (!cycles || cycles.length === 0) {
    el.innerHTML = '<p class="muted">暂无去重缺陷周期记录。</p>';
    return;
  }

  const rows = cycles
    .map((c) => {
      const stateTag = c.active
        ? '<span class="pill pill-red">活跃</span>'
        : '<span class="pill pill-green">已恢复</span>';
      const decisionText = c.decision ?? "待定级";
      return `<tr>
        <td><code>${esc(c.case_id)}</code></td>
        <td>${esc(c.effective_severity)}</td>
        <td>${stateTag} (连败 ${c.consecutive_failures} 次)</td>
        <td>
          <code>${esc(c.cycle_start_run_id)}</code>
          <button class="btn btn-mini copy-cycle-btn" type="button" data-copy="${esc(c.cycle_start_run_id)}">复制</button>
        </td>
        <td>${esc(decisionText)}</td>
      </tr>`;
    })
    .join("");

  el.innerHTML = `<table>
    <thead>
      <tr><th>用例 ID</th><th>级别</th><th>周期状态</th><th>cycle_start_run_id</th><th>改判</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderCandidateNodes(candidates) {
  const el = doc.getElementById("candidate-nodes-panel");
  if (!el) return;
  if (!candidates || candidates.length === 0) {
    el.innerHTML = '<p class="muted">暂无未注册候选页面节点。</p>';
    return;
  }

  const rows = candidates
    .map(
      (n) => `<tr>
        <td><code>${esc(n.url_pattern)}</code></td>
        <td>${esc(n.project)}</td>
        <td>${n.seen_in_cases.map((id) => `<code>${esc(id)}</code>`).join(" ")}</td>
      </tr>`,
    )
    .join("");

  el.innerHTML = `<table>
    <thead><tr><th>归一化路由模式</th><th>项目</th><th>出现用例</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderRunsTable(runs) {
  state.runs = runs;
  const el = doc.getElementById("runs-table");
  if (!el) return;

  const filterType = doc.getElementById("runs-filter-type")?.value ?? "";
  const filtered = runs.filter((r) => !filterType || r.run_type === filterType);

  if (filtered.length === 0) {
    el.innerHTML = '<p class="muted">暂无匹配的执行批次。</p>';
    return;
  }

  const rows = filtered
    .map((r) => {
      const rate = r.stats.total > 0 ? pct(r.stats.passed / r.stats.total) : "0.0%";
      return `<tr>
        <td><code>${esc(r.run_id)}</code></td>
        <td><code>${esc(r.run_type)}</code> / <code>${esc(r.trigger)}</code></td>
        <td>${statusPill(r.run_status)}</td>
        <td>${r.stats.passed} / ${r.stats.total} (${rate})</td>
        <td>${esc(r.started_at)}</td>
        <td><button class="btn btn-mini inspect-run-btn" type="button" data-run-id="${esc(r.run_id)}">查看详情</button></td>
      </tr>`;
    })
    .join("");

  el.innerHTML = `<table>
    <thead><tr><th>run_id</th><th>类型 / 触发</th><th>状态</th><th>通过 / 总数</th><th>开始时间</th><th>操作</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

async function openRunDetail(runId) {
  const card = doc.getElementById("run-detail-card");
  if (!card) return;
  const detail = await apiGet(`/api/runs/${encodeURIComponent(runId)}`);
  card.classList.remove("hidden");

  doc.getElementById("run-detail-title").textContent =
    `运行详情：${detail.run_id} (${detail.run_type} / ${detail.trigger})`;

  const linksEl = doc.getElementById("run-detail-links");
  linksEl.innerHTML = detail.excel_url
    ? `<a class="btn" href="${esc(detail.excel_url)}" target="_blank" rel="noreferrer">下载 Excel</a>`
    : "";

  const caseRows = (detail.cases ?? [])
    .map((c) => {
      const evidence = [
        c.trace_url ? `<a href="${esc(c.trace_url)}" target="_blank" rel="noreferrer">trace.zip</a>` : "",
        c.screenshot_url ? `<a href="${esc(c.screenshot_url)}" target="_blank" rel="noreferrer">截图</a>` : "",
        c.broken_zip_url ? `<a href="${esc(c.broken_zip_url)}" target="_blank" rel="noreferrer">坏用例包</a>` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      return `<tr>
        <td><code>${esc(c.case_id)}</code></td>
        <td>${esc(c.node)}</td>
        <td>${c.approved ? '<span class="pill pill-green">已确认</span>' : '<span class="pill pill-amber">预期未确认</span>'}</td>
        <td>${c.result === "passed" ? '<span class="pill pill-green">通过</span>' : categoryPill(c.category, c.needs_confirm)}</td>
        <td>${c.cycle_start_run_id ? `<code>${esc(c.cycle_start_run_id)}</code>` : "-"}</td>
        <td>${esc(c.reason ?? "-")}</td>
        <td>${evidence || "-"}</td>
      </tr>`;
    })
    .join("");

  doc.getElementById("run-detail-cases").innerHTML = `<table>
    <thead><tr><th>case_id</th><th>节点</th><th>确认状态</th><th>归类</th><th>cycle_start_run_id</th><th>原因</th><th>证据</th></tr></thead>
    <tbody>${caseRows}</tbody>
  </table>`;

  const docsEl = doc.getElementById("run-detail-docs");
  docsEl.innerHTML = `
    <div>
      <h3 style="margin:0 0 6px;font-size:0.9rem;">report.md</h3>
      <div class="doc-box">${esc(detail.report_md ?? "无 report.md")}</div>
    </div>
    <div>
      <h3 style="margin:0 0 6px;font-size:0.9rem;">bugs.md</h3>
      <div class="doc-box">${esc(detail.bugs_md ?? "无 bugs.md")}</div>
    </div>
  `;
}

function renderCasesTable(cases) {
  state.cases = cases;
  const projSelect = doc.getElementById("cases-filter-project");
  const currentProj = projSelect?.value ?? "";
  if (projSelect) {
    const projects = [...new Set(cases.map((c) => c.project))].sort();
    projSelect.innerHTML =
      '<option value="">全部项目</option>' +
      projects.map((p) => `<option value="${esc(p)}"${p === currentProj ? " selected" : ""}>${esc(p)}</option>`).join("");
  }

  const filterProj = doc.getElementById("cases-filter-project")?.value ?? "";
  const filterMethod = doc.getElementById("cases-filter-method")?.value ?? "";
  const filterStatus = doc.getElementById("cases-filter-status")?.value ?? "";

  const filtered = cases.filter(
    (c) =>
      (!filterProj || c.project === filterProj) &&
      (!filterMethod || c.method === filterMethod) &&
      (!filterStatus || c.status === filterStatus),
  );

  const el = doc.getElementById("cases-table");
  if (!el) return;
  if (filtered.length === 0) {
    el.innerHTML = '<p class="muted">暂无匹配的用例。</p>';
    return;
  }

  const rows = filtered
    .map(
      (c) => `<tr>
        <td><code>${esc(c.case_id)}</code></td>
        <td>${esc(c.title)}</td>
        <td>${esc(c.project)}</td>
        <td><code>${esc(c.node)}</code></td>
        <td>${esc(c.method)}</td>
        <td>${esc(c.automation)}</td>
        <td>${esc(c.priority)}</td>
        <td>${esc(c.owner)}</td>
        <td>${statusPill(c.status)}</td>
        <td>${c.last_result ? (c.last_result === "passed" ? '<span class="pill pill-green">passed</span>' : categoryPill(c.last_category, false)) : '<span class="muted">未运行</span>'}</td>
      </tr>`,
    )
    .join("");

  el.innerHTML = `<table>
    <thead><tr><th>case_id</th><th>标题</th><th>项目</th><th>节点</th><th>方法</th><th>自动化</th><th>优先级</th><th>负责人</th><th>状态</th><th>最近全库结果</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderGraph(graph) {
  state.graph = graph;
  const projSelect = doc.getElementById("graph-filter-project");
  const currentProj = projSelect?.value ?? "";
  if (projSelect) {
    const projects = [...new Set(graph.nodes.map((n) => n.project))].sort();
    projSelect.innerHTML =
      '<option value="">全部项目</option>' +
      projects.map((p) => `<option value="${esc(p)}"${p === currentProj ? " selected" : ""}>${esc(p)}</option>`).join("");
  }

  const filterProj = doc.getElementById("graph-filter-project")?.value ?? "";
  const nodes = graph.nodes.filter((n) => !filterProj || n.project === filterProj);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => nodeIds.has(e.from_node) || nodeIds.has(e.to_node));

  const summaryEl = doc.getElementById("graph-summary");
  if (summaryEl) {
    summaryEl.innerHTML = `
      <span>覆盖率：<strong>${pct(graph.coverage.rate)}</strong> (${graph.coverage.verified_nodes} / ${graph.coverage.total_registered_nodes})</span>
      <span>来源运行：<code>${esc(graph.source_run_id ?? "暂无")}</code></span>
      <span>活跃边：<strong>${edges.length}</strong></span>
      <span>候选节点：<strong>${graph.candidate_nodes.length}</strong></span>
    `;
  }

  const svgWrap = doc.getElementById("graph-svg-wrap");
  if (svgWrap) {
    if (nodes.length === 0) {
      svgWrap.innerHTML = '<div class="muted" style="padding:16px;">暂无已注册或已发现节点数据。</div>';
    } else {
      const cols = 4;
      const boxW = 190;
      const boxH = 54;
      const gapX = 50;
      const gapY = 48;
      const width = Math.max(820, Math.min(cols, nodes.length) * (boxW + gapX) + 40);
      const rowsCount = Math.ceil(nodes.length / cols);
      const height = Math.max(220, rowsCount * (boxH + gapY) + 40);

      const pos = new Map();
      nodes.forEach((n, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        pos.set(n.id, {
          x: 24 + col * (boxW + gapX),
          y: 24 + row * (boxH + gapY),
        });
      });

      const edgeSvg = edges
        .map((e) => {
          const from = pos.get(e.from_node);
          const to = pos.get(e.to_node);
          if (!from || !to) return "";
          const x1 = from.x + boxW / 2;
          const y1 = from.y + boxH / 2;
          const x2 = to.x + boxW / 2;
          const y2 = to.y + boxH / 2;
          const color =
            e.status === "verified" ? "#16a34a" : e.status === "excluded" ? "#94a3b8" : "#d97706";
          const dash = e.status === "excluded" ? ' stroke-dasharray="5,5"' : "";
          return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="2"${dash} marker-end="url(#arrow)" />`;
        })
        .join("");

      const nodeSvg = nodes
        .map((n) => {
          const p = pos.get(n.id);
          const fill =
            n.status === "verified" ? "#dcfce7" : n.status === "pending" ? "#fef3c7" : "#f1f5f9";
          const stroke =
            n.status === "verified" ? "#16a34a" : n.status === "pending" ? "#d97706" : "#94a3b8";
          return `<g>
            <rect x="${p.x}" y="${p.y}" width="${boxW}" height="${boxH}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
            <text x="${p.x + 10}" y="${p.y + 22}" font-size="12" font-weight="600" fill="#182230">${esc(n.id)}</text>
            <text x="${p.x + 10}" y="${p.y + 40}" font-size="11" fill="#475569">${esc(n.status)} · ${n.cases.length} 用例</text>
          </g>`;
        })
        .join("");

      svgWrap.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
          </marker>
        </defs>
        ${edgeSvg}
        ${nodeSvg}
      </svg>`;
    }
  }

  doc.getElementById("graph-nodes-table").innerHTML = nodes.length
    ? `<table>
        <thead><tr><th>节点 ID</th><th>状态</th><th>已注册</th><th>挂载用例</th></tr></thead>
        <tbody>${nodes
          .map(
            (n) => `<tr>
              <td><code>${esc(n.id)}</code></td>
              <td>${statusPill(n.status)}${n.has_failure_flag ? ' <span class="pill pill-red">含失败标记</span>' : ""}</td>
              <td>${n.registered ? "是" : "候选"}</td>
              <td>${n.cases.length}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table>`
    : '<p class="muted">暂无节点。</p>';

  doc.getElementById("graph-edges-table").innerHTML = edges.length
    ? `<table>
        <thead><tr><th>起点</th><th>终点</th><th>状态</th><th>关联用例</th></tr></thead>
        <tbody>${edges
          .map(
            (e) => `<tr>
              <td><code>${esc(e.from_node)}</code></td>
              <td><code>${esc(e.to_node)}</code></td>
              <td>${statusPill(e.status)}</td>
              <td>${e.case_ids.map((id) => `<code>${esc(id)}</code>`).join(" ")}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table>`
    : '<p class="muted">暂无页面跳转边。</p>';
}

function renderRerunsTable(reruns) {
  const el = doc.getElementById("reruns-list-table");
  if (!el) return;
  if (!reruns || reruns.length === 0) {
    el.innerHTML = '<p class="muted">暂无手工重跑记录。</p>';
    return;
  }

  const rows = reruns
    .map(
      (r) => `<tr>
        <td><code>${esc(r.run_id)}</code></td>
        <td>${esc((r.projects ?? []).join(", "))}</td>
        <td>${statusPill(r.run_status)}</td>
        <td>${r.stats.passed} / ${r.stats.total}</td>
        <td>${esc(r.started_at)}</td>
      </tr>`,
    )
    .join("");

  el.innerHTML = `<table>
    <thead><tr><th>run_id</th><th>项目</th><th>状态</th><th>通过 / 总数</th><th>时间</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

async function loadAllData() {
  try {
    showBanner("");
    const [overview, runsData, casesData, graphData] = await Promise.all([
      apiGet("/api/overview"),
      apiGet("/api/runs"),
      apiGet("/api/cases"),
      apiGet("/api/graph"),
    ]);
    renderOverview(overview);
    renderRunsTable(runsData.runs ?? []);
    renderCasesTable(casesData.cases ?? []);
    renderGraph(graphData);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`数据加载失败：${msg}`);
  }
}

function switchTab(tabName) {
  state.activeTab = tabName;
  doc.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
  });
  doc.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
}

function setupEvents() {
  doc.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");
      if (target) switchTab(target);
    });
  });

  doc.getElementById("refresh-btn")?.addEventListener("click", () => {
    void loadAllData();
  });

  doc.getElementById("runs-filter-type")?.addEventListener("change", () => {
    renderRunsTable(state.runs);
  });

  ["cases-filter-project", "cases-filter-method", "cases-filter-status"].forEach((id) => {
    doc.getElementById(id)?.addEventListener("change", () => {
      renderCasesTable(state.cases);
    });
  });

  doc.getElementById("graph-filter-project")?.addEventListener("change", () => {
    if (state.graph) renderGraph(state.graph);
  });

  doc.body.addEventListener("click", (evt) => {
    const target = evt.target;
    if (!(target instanceof win.HTMLElement)) return;

    const copyBtn = target.closest(".copy-cycle-btn");
    if (copyBtn) {
      const val = copyBtn.getAttribute("data-copy");
      if (val && globalThis.navigator?.clipboard) {
        void globalThis.navigator.clipboard.writeText(val);
        copyBtn.textContent = "已复制";
        globalThis.setTimeout(() => {
          copyBtn.textContent = "复制";
        }, 1200);
      }
      return;
    }

    const inspectBtn = target.closest(".inspect-run-btn");
    if (inspectBtn) {
      const runId = inspectBtn.getAttribute("data-run-id");
      if (runId) {
        void openRunDetail(runId);
      }
    }
  });

  doc.getElementById("rerun-form")?.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const projectInput = doc.getElementById("rerun-project");
    const casesInput = doc.getElementById("rerun-cases");
    const reqInput = doc.getElementById("rerun-requester");
    const feedback = doc.getElementById("rerun-feedback");

    const project = projectInput.value.trim();
    const rawCases = casesInput.value.trim();
    const requestedBy = reqInput.value.trim();
    const caseIds =
      rawCases === "all"
        ? "all"
        : rawCases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);

    feedback.classList.remove("hidden", "error");
    feedback.textContent = "正在提交手工重跑请求...";

    try {
      const res = await globalThis.fetch("/api/rerun", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project,
          case_ids: caseIds,
          ...(requestedBy ? { requested_by: requestedBy } : {}),
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      feedback.textContent = `已受理（${payload.mode}）：${payload.message}${payload.queue_file ? ` [${payload.queue_file}]` : ""}`;
      void loadAllData();
    } catch (err) {
      feedback.classList.add("error");
      feedback.textContent = `重跑触发失败：${err instanceof Error ? err.message : String(err)}`;
    }
  });
}

setupEvents();
void loadAllData();
