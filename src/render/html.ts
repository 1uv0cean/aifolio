import type { PayloadV2 } from "../schema.js";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface RenderHtmlOptions {
  lang?: "en" | "ko";
}

/**
 * Self-contained offline HTML portfolio (Methodology v2.0).
 * Honest provenance labels, >=4.5:1 WCAG contrast, literal bar widths,
 * semantic keyboard-accessible buttons and modal dialog focus management.
 */
export function renderPortfolioHtml(payload: PayloadV2, opts: RenderHtmlOptions = {}): string {
  const initialLang = opts.lang === "ko" ? "ko" : "en";
  const provTitle = payload.provenance === "synthetic_demo" ? "Synthetic Demo" : "Self-reported Local Scan";
  const title = `aifolio — ${provTitle} (v${payload.methodologyVersion})`;
  const payloadJson = safeJsonForScript(payload);

  return `<!doctype html>
<html lang="${initialLang}" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root{
    --bg:#0b0d12;--card:#13161d;--card-2:#191d26;--border:#2b3242;--border-strong:#3d465b;
    --text:#eef1f6;--muted:#b2bacb;--dim:#98a2b8;
    --accent:#6ee7b7;--accent-soft:rgba(110,231,183,.14);--accent-2:#60a5fa;--warn:#fbbf24;
    --heat-0:#1b202b;--heat-1:#0f4c3a;--heat-2:#147a5b;--heat-3:#1db584;--heat-4:#6ee7b7;
    --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
  }
  [data-theme="light"]{
    --bg:#f6f7fa;--card:#ffffff;--card-2:#f0f2f6;--border:#d4d9e2;--border-strong:#b6bfce;
    --text:#111827;--muted:#374151;--dim:#4b5563;
    --accent:#047857;--accent-soft:rgba(4,120,87,.12);--accent-2:#1d4ed8;--warn:#92400e;
    --heat-0:#e5e7eb;--heat-1:#a7f3d0;--heat-2:#34d399;--heat-3:#059669;--heat-4:#064e3b;
  }
  *{box-sizing:border-box}
  html,body{margin:0;background:var(--bg);color:var(--text);font-family:var(--sans);line-height:1.45}
  .shell{max-width:1120px;margin:0 auto;padding:20px 16px 40px}
  .topbar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px}
  .brand{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
  .logo{display:inline-flex;align-items:center;gap:8px;font-family:var(--font-mono,var(--mono));font-weight:700;font-size:17px}
  .str-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:10px}
  @media (max-width:860px){.str-grid{grid-template-columns:minmax(0,1fr)}}
  .str-tile{padding:12px;border-radius:10px;background:var(--card-2);border:1px solid var(--border);display:flex;flex-direction:column;gap:5px}
  .str-rank{font-family:var(--mono);font-size:10.5px;font-weight:700;color:var(--accent);text-transform:uppercase}
  .str-title{font-size:13.5px;font-weight:700;margin:0}
  .str-desc{font-size:12.5px;color:var(--muted);margin:0}
  .str-proof{font-family:var(--mono);font-size:11px;color:var(--accent-2);margin-top:auto}
  .pill{font-family:var(--mono);font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid var(--border-strong);background:var(--card-2);color:var(--muted)}
  .pill-warn{color:var(--warn);border-color:var(--warn)}
  .controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  button{font-family:inherit;font-size:12.5px;color:var(--text);background:var(--card);border:1px solid var(--border-strong);border-radius:8px;padding:6px 12px;cursor:pointer}
  button:hover{background:var(--card-2)}
  button:focus-visible{outline:2px solid var(--accent-2);outline-offset:2px}
  .btn-primary{background:var(--accent-soft);border-color:var(--accent);color:var(--text);font-weight:600}
  .grid{display:grid;gap:12px;margin-bottom:12px}
  .grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}
  @media (max-width:860px){.grid-2{grid-template-columns:minmax(0,1fr)}}
  .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:16px;min-width:0}
  .card-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap}
  .card-title{margin:0;font-size:14px;font-weight:700}
  .meta{font-family:var(--mono);font-size:12px;color:var(--dim)}
  .overall{font-family:var(--mono);font-size:40px;font-weight:800;color:var(--accent)}
  .axis-list{display:flex;flex-direction:column;gap:8px}
  .axis-btn{width:100%;text-align:left;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--card-2)}
  .axis-btn[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-soft)}
  .axis-row{display:flex;justify-content:space-between;align-items:center;gap:10px;font-weight:600;margin-bottom:6px}
  .bar-track{height:8px;border-radius:999px;background:var(--bg);overflow:hidden;border:1px solid var(--border)}
  .bar-fill{height:100%;border-radius:999px;background:var(--accent)}
  .chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
  .chip{font-family:var(--mono);font-size:11.5px;padding:2px 8px;border-radius:6px;background:var(--card);border:1px solid var(--border);color:var(--muted)}
  .tool-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
  .tool-card{padding:10px;border-radius:10px;background:var(--card-2);border:1px solid var(--border);min-width:0}
  .tool-head{display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:600;margin-bottom:6px}
  .spec-bar{display:flex;height:12px;border-radius:999px;overflow:hidden;background:var(--bg);border:1px solid var(--border);margin-bottom:10px}
  .hm-grid{display:grid;grid-template-columns:repeat(26,11px);gap:3px;overflow-x:auto;padding-bottom:6px}
  .hm-cell{width:11px;height:11px;border-radius:2px;background:var(--heat-0)}
  .hm-cell[data-observed="false"]{opacity:.28}
  .hm-cell[data-level="1"]{background:var(--heat-1)}
  .hm-cell[data-level="2"]{background:var(--heat-2)}
  .hm-cell[data-level="3"]{background:var(--heat-3)}
  .hm-cell[data-level="4"]{background:var(--heat-4)}
  .cli-box{display:flex;align-items:center;gap:8px;background:var(--card-2);border:1px solid var(--border);border-radius:10px;padding:6px 10px;font-family:var(--mono);font-size:12.5px}
  dialog{background:var(--card);color:var(--text);border:1px solid var(--border-strong);border-radius:14px;max-width:760px;width:92vw;padding:18px}
  dialog::backdrop{background:rgba(0,0,0,.6)}
  pre{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px;max-height:55vh;overflow:auto;font-family:var(--mono);font-size:12px;white-space:pre-wrap;word-break:break-word}
</style>
</head>
<body>
<main class="shell" id="app"></main>
<dialog id="jsonDialog" aria-labelledby="jsonDialogTitle">
  <div class="card-head">
    <h2 class="card-title" id="jsonDialogTitle">Anonymized Payload (JSON)</h2>
    <button type="button" id="closeDialogBtn">Close</button>
  </div>
  <pre id="jsonPre"></pre>
  <div class="controls" style="justify-content:flex-end;margin-top:10px;">
    <button type="button" class="btn-primary" id="copyJsonBtn">Copy JSON</button>
  </div>
</dialog>
<script id="aifolio-data" type="application/json">${payloadJson}</script>
<script>
(() => {
  const data = JSON.parse(document.getElementById("aifolio-data").textContent || "{}");
  let lang = document.documentElement.lang === "ko" ? "ko" : "en";
  let activeAxis = "harness";
  let lastTrigger = null;

  const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const copyText = async (text, btn, idleLabel, doneLabel) => {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = doneLabel;
      setTimeout(() => { btn.textContent = idleLabel; }, 1400);
    } catch {
      btn.textContent = lang === "ko" ? "복사 실패" : "Copy failed";
      setTimeout(() => { btn.textContent = idleLabel; }, 1400);
    }
  };

  const AXIS_META = [
    ["harness", "Harness & Environment", "하네스 · 환경 설계", "#6ee7b7"],
    ["agentic", "Agentic Depth & Checks", "에이전트 활용 · 검증", "#60a5fa"],
    ["efficiency", "Context Efficiency", "컨텍스트 캐시 효율", "#a78bfa"],
    ["spectrum", "Work Spectrum", "작업 유형 스펙트럼", "#fbbf24"],
    ["consistency", "Consistency & Rhythm", "지속성 · 활동 리듬", "#34d399"],
  ];

  const LEVEL_LABEL = {
    direct: ["direct log", "직접 로그"],
    metadata_only: ["metadata only", "메타데이터만"],
    config_only: ["config only", "설정만 감지"],
    absent: ["not found", "미감지"],
  };

  const ARCH = {
    harness_architect: ["Harness Architect", "하네스 설계자"],
    agentic_orchestrator: ["Agentic Orchestrator", "에이전트 지휘자"],
    efficiency_engineer: ["Efficiency Engineer", "효율 최적화 엔지니어"],
    fullstack_builder: ["Full-Stack AI Builder", "풀스택 AI 빌더"],
    multi_tool_polyglot: ["Multi-Tool Polyglot", "다중 도구 숙련자"],
    insufficient_evidence: ["Insufficient Evidence", "직접 관측 데이터 부족"],
  };

  function axisChips(id) {
    const ev = data.axes[id].evidence;
    if (id === "harness") return [
      [lang==="ko"?"지침 파일":"Instructions", ev.instructionFiles],
      [lang==="ko"?"스킬":"Skills", ev.customSkills],
      ["MCP regs", ev.mcpRegistrations + (ev.mcpCategories.length ? " (" + ev.mcpCategories.join(",") + ")" : "")],
      ["Hooks", ev.hooks],
    ];
    if (id === "agentic") return [
      [lang==="ko"?"관측 작업":"Tasks", ev.observedTasks],
      [lang==="ko"?"평균 단계":"Avg steps", ev.avgStepsPerTask ?? "N/A"],
      ["Plan", ev.planModePct !== null ? ev.planModePct + "%" : "N/A"],
      ["Subagent", ev.subagentParentPct !== null ? ev.subagentParentPct + "%" : "N/A"],
      [lang==="ko"?"최종 수정 후 검증":"Verify", ev.verifyAttemptedPct !== null ? ev.verifyAttemptedPct + "%" : "N/A"],
    ];
    if (id === "efficiency") return [
      [lang==="ko"?"캐시 적중":"Cache read", ev.cacheHitPct !== null ? ev.cacheHitPct + "%" : "N/A"],
      [lang==="ko"?"토큰 턴":"Token turns", ev.tokenTurns],
      [lang==="ko"?"알 수 없는 모델":"Unknown tiers", ev.unknownTierCount],
    ];
    if (id === "spectrum") return [
      [lang==="ko"?"분류 이벤트":"Classified", ev.classifiedEvents],
      [lang==="ko"?"미분류":"Unclassified", ev.unclassifiedEvents],
      [lang==="ko"?"활성 영역":"Active areas", ev.activeAreas + "/5"],
    ];
    return [
      [lang==="ko"?"직접 도구":"Direct tools", ev.directTools],
      [lang==="ko"?"메타 도구":"Metadata tools", ev.metadataOnlyTools],
      [lang==="ko"?"직접 활동일":"Active days", ev.directActiveDays],
      [lang==="ko"?"추이":"Trend", ev.trendComparable && ev.trendDeltaPct !== null ? (ev.trendDeltaPct >= 0 ? "+" : "") + ev.trendDeltaPct + "%" : "N/A"],
    ];
  }

  function render() {
    document.documentElement.lang = lang;
    const isDemo = data.provenance === "synthetic_demo";
    const provText = isDemo
      ? (lang==="ko" ? "가상 데모" : "Synthetic Demo")
      : (lang==="ko" ? "로컬 스캔 (자가 보고)" : "Self-reported Local Scan");
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const overall = data.overallScore !== null ? data.overallScore + " / 100" : "N/A";
    const archLabel = (ARCH[data.archetype] || ARCH.insufficient_evidence)[lang==="ko"?1:0];

    const axesHtml = AXIS_META.map(([id, en, ko, color]) => {
      const ax = data.axes[id];
      const sc = ax.score !== null ? ax.score : 0;
      const scText = ax.score !== null ? String(ax.score) : "N/A";
      const chips = axisChips(id).map(([k, v]) => '<span class="chip">' + esc(k) + ': <strong>' + esc(v) + '</strong></span>').join("");
      return '<button type="button" class="axis-btn" data-axis="' + id + '" aria-pressed="' + (activeAxis===id) + '">' +
        '<div class="axis-row"><span>' + esc(lang==="ko"?ko:en) + '</span><span>' + esc(scText) + '</span></div>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + sc + '%;background:' + color + '"></div></div>' +
        '<div class="chips">' + chips + '</div></button>';
    }).join("");

    const toolsHtml = data.tools.map((t) => {
      const lvl = (LEVEL_LABEL[t.telemetryLevel] || LEVEL_LABEL.absent)[lang==="ko"?1:0];
      return '<div class="tool-card">' +
        '<div class="tool-head"><span>' + esc(t.name) + '</span><span class="meta">' + t.share + '%</span></div>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + t.share + '%"></div></div>' +
        '<div class="chips"><span class="chip">' + esc(lvl) + '</span><span class="chip">' + t.sessions + ' sessions</span></div></div>';
    }).join("");

    const spec = data.spectrum;
    const specBar = [
      ["#6ee7b7", spec.feature, lang==="ko"?"기능":"Feature"],
      ["#60a5fa", spec.debug, lang==="ko"?"디버그":"Debug"],
      ["#a78bfa", spec.testVerify, lang==="ko"?"테스트·검증":"Test/Verify"],
      ["#fbbf24", spec.refactor, lang==="ko"?"리팩터":"Refactor"],
      ["#f472b6", spec.designReview, lang==="ko"?"설계·리뷰":"Design"],
    ];

    const hmCells = data.activity.buckets.map((b) =>
      '<div class="hm-cell" data-level="' + b.level + '" data-observed="' + b.observed + '" title="' + esc(b.date + (b.observed ? ": " + b.sessions + " sessions" : ": unobserved")) + '"></div>'
    ).join("");

    const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true"><defs><linearGradient id="afg" x1="6" y1="6" x2="26" y2="26" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#6ee7b7"/><stop offset="100%" stop-color="#60a5fa"/></linearGradient></defs><rect x="1" y="1" width="30" height="30" rx="8" fill="#13161d" stroke="#283040" stroke-width="1.5"/><path d="M16 7.5L8.2 22.8H11.6L16 14.1L20.4 22.8H23.8L16 7.5Z" fill="url(#afg)"/><path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="#13161d" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="url(#afg)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const buildStrengths = () => {
      const h = data.harness, ag = data.axes.agentic.evidence, ef = data.efficiency, sp = data.spectrum, ac = data.activity;
      const items = [];
      const totalH = h.instructionFiles + h.customSkills + h.mcpRegistrations + h.hooks;
      if (totalH > 0 || typeof data.axes.harness.score === "number") {
        items.push({ w: data.axes.harness.score ?? Math.min(75, totalH * 6), b: lang==="ko"?"하네스":"Harness", t: lang==="ko"?"재현 가능한 AI 작업 환경 설계":"Repeatable AI Environment Setup", d: lang==="ko"?"규칙·스킬·MCP·Hook으로 일관된 AI 협업 환경을 유지합니다.":"Encodes project rules, skills, MCP tools, and hooks.", p: (lang==="ko"?"지침 ":"") + h.instructionFiles + (lang==="ko"?" · 스킬 ":" instructions · ") + h.customSkills + " skills · " + h.mcpRegistrations + " MCP" });
      }
      if (ag.observedTasks > 0 || typeof data.axes.agentic.score === "number") {
        const pp = ef.verifyPassedRatio !== null ? Math.round(ef.verifyPassedRatio * 100) : null;
        items.push({ w: data.axes.agentic.score ?? Math.min(72, (pp ?? 40) * 0.8), b: lang==="ko"?"에이전트·검증":"Agentic", t: lang==="ko"?"수정 후 끝까지 검증하는 실행 습관":"Verification-Backed Execution", d: lang==="ko"?"계획·서브에이전트 분업과 수정 후 검증 루프로 품질을 챙깁니다.":"Pairs planning and delegation with post-edit checks.", p: "Plan " + (ag.planModePct ?? "N/A") + "% · Pass " + (pp !== null ? pp + "%" : "N/A") });
      }
      if (ef.cacheHitRatio !== null || typeof data.axes.efficiency.score === "number") {
        const cp = ef.cacheHitRatio !== null ? Math.round(ef.cacheHitRatio * 100) : null;
        items.push({ w: data.axes.efficiency.score ?? Math.min(70, cp ?? 40), b: lang==="ko"?"효율":"Efficiency", t: lang==="ko"?"컨텍스트 캐시 재사용 최적화":"High-Efficiency Context Reuse", d: lang==="ko"?"높은 캐시 적중률로 속도와 비용을 함께 관리합니다.":"Sustains prompt-cache reuse across token-bearing turns.", p: (cp !== null ? cp + "%" : "N/A") + " cache · " + data.axes.efficiency.evidence.tokenTurns + " turns" });
      }
      if (data.axes.spectrum.evidence.activeAreas >= 3 || typeof data.axes.spectrum.score === "number") {
        items.push({ w: data.axes.spectrum.score ?? Math.min(68, data.axes.spectrum.evidence.activeAreas * 13), b: lang==="ko"?"전 주기":"Full-Cycle", t: lang==="ko"?"개발 전 주기 AI 활용 폭":"Full-Lifecycle Workflow Breadth", d: lang==="ko"?"구현·디버깅·테스트·리팩터링·설계 리뷰 전반에 활용합니다.":"Applies AI across build, debug, test, refactor, and review.", p: data.axes.spectrum.evidence.activeAreas + "/5 areas" });
      }
      if (ac.activeDays > 0 || typeof data.axes.consistency.score === "number") {
        items.push({ w: data.axes.consistency.score ?? Math.min(66, ac.activeDays * 2), b: lang==="ko"?"리듬":"Cadence", t: lang==="ko"?"꾸준한 AI 협업 실행 리듬":"Consistent AI Pairing Cadence", d: lang==="ko"?"장기 기간 동안 안정적인 활동일과 스트릭을 유지합니다.":"Sustains regular sessions and multi-day streaks.", p: ac.activeDays + " active days · " + ac.longestStreak + "d max streak" });
      }
      return items.sort((a, b) => b.w - a.w).slice(0, 3);
    };
    const strHtml = buildStrengths().map((it, i) => '<div class="str-tile"><div class="str-rank">#' + (i+1) + ' · ' + esc(it.b) + '</div><h3 class="str-title">' + esc(it.t) + '</h3><p class="str-desc">' + esc(it.d) + '</p><div class="str-proof">' + esc(it.p) + '</div></div>').join("");

    document.getElementById("app").innerHTML =
      '<header class="topbar">' +
        '<div class="brand"><span class="logo">' + LOGO_SVG + 'aifolio</span>' +
        '<span class="pill pill-warn">' + esc(provText) + '</span>' +
        '<span class="meta">v' + esc(data.methodologyVersion) + ' · ' + esc(data.windowStart) + ' → ' + esc(data.windowEnd) + '</span></div>' +
        '<div class="controls">' +
          '<button type="button" id="langBtn">' + (lang==="ko"?"EN":"KO") + '</button>' +
          '<button type="button" id="themeBtn">' + (isDark ? (lang==="ko"?"라이트":"Light") : (lang==="ko"?"다크":"Dark")) + '</button>' +
          '<button type="button" class="btn-primary" id="inspectBtn">' + (lang==="ko"?"익명 JSON 보기":"Inspect JSON") + '</button>' +
        '</div>' +
      '</header>' +
      '<section class="card" style="margin-bottom:12px;">' +
        '<div class="card-head"><div><div class="meta">' + esc(archLabel) + '</div><div class="overall">' + esc(overall) + '</div></div>' +
        '<div class="cli-box"><code>npx aifolio --local</code><button type="button" id="copyCliBtn">' + (lang==="ko"?"복사":"Copy") + '</button></div></div>' +
        '<p class="meta" style="margin:0;">' + (lang==="ko"
          ? "이 리포트는 로컬 로그에서 스스로 집계한 참고 지표입니다. 외부 기관 인증이나 채용 평가 점수가 아니며, 프롬프트·코드·레포명은 포함되지 않습니다."
          : "Self-reported local workflow summary. Not independently attested or validated for hiring. 0 prompts, 0 code snippets, 0 repo names.") + '</p>' +
      '</section>' +
      '<section class="card" style="margin-bottom:12px;">' +
        '<div class="card-head"><h2 class="card-title">' + (data.eligibility.compositeEligible ? (lang==="ko"?"핵심 강점 · 뭘 잘하는지":"What This Developer Excels At") : (lang==="ko"?"관측된 강점 하이라이트":"Observed Highlights")) + '</h2><span class="meta">' + (lang==="ko"?"직접 로그 근거 기반":"Direct local evidence") + '</span></div>' +
        (strHtml ? '<div class="str-grid">' + strHtml + '</div>' : '<p class="meta">' + (lang==="ko"?"직접 관측 데이터가 부족합니다.":"Not enough direct telemetry yet.") + '</p>') +
      '</section>' +
      '<section class="grid grid-2">' +
        '<div class="card"><div class="card-head"><h2 class="card-title">' + (lang==="ko"?"근거 기반 5축 분석":"Evidence-First Breakdown") + '</h2><span class="meta">' + data.directSessions + ' direct / ' + data.totalSessions + ' total</span></div><div class="axis-list">' + axesHtml + '</div></div>' +
        '<div class="card"><div class="card-head"><h2 class="card-title">' + (lang==="ko"?"작업 스펙트럼 & 커버리지":"Work Spectrum & Coverage") + '</h2><span class="meta">' + data.scanCoverage.skippedArchives + ' archives unparsed</span></div>' +
          '<div class="spec-bar">' + specBar.map(([c,w]) => '<div style="width:' + w + '%;background:' + c + '"></div>').join("") + '</div>' +
          '<div class="chips" style="margin-bottom:14px;">' + specBar.map(([c,w,lbl]) => '<span class="chip"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:' + c + ';margin-right:4px"></span>' + esc(lbl) + ' ' + w + '%</span>').join("") + '</div>' +
          '<h3 class="card-title" style="margin:12px 0 8px">' + (lang==="ko"?"26주 활동 리듬 (고유 세션 시작일)":"26-Week Activity (Unique Sessions Started)") + '</h3>' +
          '<div class="hm-grid">' + hmCells + '</div>' +
          '<div class="meta">' + data.activity.activeDays + ' active days · streak ' + data.activity.streakDays + ' (max ' + data.activity.longestStreak + ')</div>' +
        '</div>' +
      '</section>' +
      '<section class="card"><div class="card-head"><h2 class="card-title">' + (lang==="ko"?"AI 도구 생태계 (8종 어댑터)":"AI Tool Ecosystem (8 Adapters)") + '</h2><span class="meta">' + data.detectedToolCount + '/8 detected</span></div>' + (toolsHtml ? '<div class="tool-grid">' + toolsHtml + '</div>' : '<p class="meta">' + (lang==="ko"?"표시할 도구가 없습니다.":"No visible tools.") + '</p>') + '</section>';

    document.getElementById("langBtn").onclick = () => { lang = lang === "ko" ? "en" : "ko"; render(); };
    document.getElementById("themeBtn").onclick = () => {
      document.documentElement.setAttribute("data-theme", isDark ? "light" : "dark");
      render();
    };
    document.getElementById("copyCliBtn").onclick = (e) => copyText("npx aifolio --local", e.target, lang==="ko"?"복사":"Copy", lang==="ko"?"복사됨":"Copied");
    document.getElementById("inspectBtn").onclick = (e) => {
      lastTrigger = e.target;
      document.getElementById("jsonPre").textContent = JSON.stringify(data, null, 2);
      const dlg = document.getElementById("jsonDialog");
      dlg.showModal();
      document.getElementById("closeDialogBtn").focus();
    };
    document.querySelectorAll(".axis-btn").forEach((b) => {
      b.onclick = () => { activeAxis = b.getAttribute("data-axis"); render(); };
    });
  }

  const dlg = document.getElementById("jsonDialog");
  document.getElementById("closeDialogBtn").onclick = () => dlg.close();
  dlg.addEventListener("close", () => lastTrigger?.focus());
  document.getElementById("copyJsonBtn").onclick = (e) =>
    copyText(JSON.stringify(data, null, 2), e.target, "Copy JSON", "Copied");

  render();
})();
</script>
</body>
</html>`;
}
