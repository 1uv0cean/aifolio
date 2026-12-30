import type { LangOption, PayloadV1 } from "../schema.js";
import { renderBadgeSvg } from "./badge.js";
import { ARCHETYPE_LABELS } from "./i18n.js";

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface RenderHtmlOptions {
  lang?: LangOption;
  displayName?: string;
  handle?: string;
}

export function renderPortfolioHtml(
  payload: PayloadV1,
  opts: RenderHtmlOptions = {}
): string {
  const initialLang: LangOption = opts.lang ?? "en";
  const displayName = opts.displayName ?? "Local Developer";
  const handle = opts.handle ?? "local-scan";
  const badgeSvg = renderBadgeSvg(payload);
  const embeddedPayload = safeJsonForScript(payload);
  const embeddedMeta = safeJsonForScript({
    initialLang,
    displayName,
    handle,
    archetypes: ARCHETYPE_LABELS,
  });
  const payloadKb = (Buffer.byteLength(JSON.stringify(payload), "utf8") / 1024).toFixed(1);

  return `<!doctype html>
<html lang="${initialLang}" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>aifolio — AI Engineering Capability Portfolio</title>
  <style>
    :root {
      --bg: #0a0b0e;
      --bg-subtle: #111318;
      --card: #13161c;
      --card-hover: #181c24;
      --border: #232833;
      --border-strong: #313847;
      --text: #eceef2;
      --text-muted: #949cb0;
      --text-dim: #687084;
      --accent: #6ee7b7;
      --accent-2: #60a5fa;
      --accent-3: #a78bfa;
      --accent-soft: rgba(110, 231, 183, 0.12);
      --accent-2-soft: rgba(96, 165, 250, 0.12);
      --heat-0: #1b202b;
      --heat-1: #0d4435;
      --heat-2: #126d51;
      --heat-3: #1da276;
      --heat-4: #4ee3ad;
      --radius: 10px;
      --radius-sm: 6px;
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
      --font-sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    }
    html[data-theme="light"] {
      --bg: #f6f7f9;
      --bg-subtle: #eef0f4;
      --card: #ffffff;
      --card-hover: #f9fafc;
      --border: #e1e4ea;
      --border-strong: #c8cdd8;
      --text: #11141a;
      --text-muted: #525968;
      --text-dim: #7b8394;
      --accent: #059669;
      --accent-2: #2563eb;
      --accent-3: #7c3aed;
      --accent-soft: rgba(5, 150, 105, 0.1);
      --accent-2-soft: rgba(37, 99, 235, 0.09);
      --heat-0: #ebedf2;
      --heat-1: #a7f3d0;
      --heat-2: #6ee7b7;
      --heat-3: #10b981;
      --heat-4: #047857;
      --shadow: 0 10px 28px rgba(17, 20, 26, 0.12);
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 13.5px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .shell { max-width: 1220px; margin: 0 auto; padding: 14px 18px 28px; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding-bottom: 12px; border-bottom: 1px solid var(--border); flex-wrap: wrap;
    }
    .brand-group { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .logo { display: inline-flex; align-items: center; gap: 7px; font-family: var(--font-mono); font-weight: 700; font-size: 14px; letter-spacing: -0.02em; }
    .logo-dot { width: 9px; height: 9px; border-radius: 3px; background: linear-gradient(135deg, var(--accent), var(--accent-2)); }
    .handle-pill { font-family: var(--font-mono); font-size: 12px; color: var(--text-muted); background: var(--bg-subtle); border: 1px solid var(--border); padding: 2px 8px; border-radius: 999px; }
    .verified-badge { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; color: var(--accent); background: var(--accent-soft); border: 1px solid rgba(110, 231, 183, 0.28); padding: 2px 8px; border-radius: 999px; }
    html[data-theme="light"] .verified-badge { border-color: rgba(5, 150, 105, 0.28); }
    .controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .btn {
      display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px;
      font-size: 12px; font-weight: 500; font-family: inherit; color: var(--text);
      background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-sm); cursor: pointer;
    }
    .btn:hover { background: var(--card-hover); border-color: var(--border-strong); }
    .btn-primary { background: var(--accent-soft); border-color: rgba(110, 231, 183, 0.35); color: var(--accent); }
    html[data-theme="light"] .btn-primary { border-color: rgba(5, 150, 105, 0.35); }
    .btn-seg { padding: 3px; display: inline-flex; gap: 2px; background: var(--bg-subtle); border: 1px solid var(--border); border-radius: var(--radius-sm); }
    .btn-seg button { border: 0; background: transparent; color: var(--text-muted); font-family: var(--font-mono); font-size: 11px; font-weight: 600; padding: 3px 7px; border-radius: 4px; cursor: pointer; }
    .btn-seg button.active { background: var(--card); color: var(--text); }
    .profile-strip { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 0 12px; flex-wrap: wrap; }
    .profile-main { display: flex; align-items: center; gap: 12px; }
    .avatar {
      width: 44px; height: 44px; border-radius: 10px; background: linear-gradient(135deg, #1d293b, #0f3d33);
      border: 1px solid var(--border-strong); display: grid; place-items: center;
      font-family: var(--font-mono); font-weight: 700; font-size: 15px; color: var(--accent); flex-shrink: 0;
    }
    html[data-theme="light"] .avatar { background: linear-gradient(135deg, #e0f2fe, #d1fae5); color: #065f46; }
    .profile-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .profile-name { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
    .archetype-badge { font-size: 11.5px; font-weight: 600; color: var(--accent-2); background: var(--accent-2-soft); border: 1px solid rgba(96, 165, 250, 0.3); padding: 2px 8px; border-radius: 999px; }
    .profile-sub { font-size: 12.5px; color: var(--text-muted); margin-top: 2px; }
    .cli-pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: var(--radius-sm); background: var(--bg-subtle); border: 1px solid var(--border); font-family: var(--font-mono); font-size: 12px; color: var(--text-muted); }
    .cli-pill code { color: var(--text); }
    .cli-pill button { border: 0; background: transparent; color: var(--accent); font-family: inherit; font-size: 11px; font-weight: 600; cursor: pointer; padding: 2px 5px; border-radius: 4px; }
    .grid { display: grid; gap: 12px; }
    .grid-hero { grid-template-columns: 360px 1fr; }
    .grid-2 { grid-template-columns: 1.18fr 0.82fr; margin-top: 12px; }
    .grid-bottom { grid-template-columns: 1.35fr 0.65fr; margin-top: 12px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
    .card-header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .card-title { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin: 0; }
    .card-meta { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); }
    .radar-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; }
    .radar-score-line { display: flex; align-items: baseline; gap: 8px; width: 100%; justify-content: space-between; padding-top: 6px; border-top: 1px solid var(--border); font-size: 12px; color: var(--text-muted); }
    .overall-num { font-family: var(--font-mono); font-size: 20px; font-weight: 700; color: var(--text); }
    .radar-hint { font-size: 11px; color: var(--text-dim); }
    .radar-node { cursor: pointer; }
    .radar-label { font-family: var(--font-sans); font-size: 11px; fill: var(--text-muted); cursor: pointer; }
    .radar-label.active, .radar-label:hover { fill: var(--accent); font-weight: 700; }
    .axis-list { display: flex; flex-direction: column; gap: 8px; }
    .axis-row { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg-subtle); cursor: pointer; }
    .axis-row:hover, .axis-row.active { border-color: var(--accent); background: var(--card-hover); }
    .axis-top { display: grid; grid-template-columns: 200px 1fr 44px; align-items: center; gap: 10px; }
    .axis-name-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .axis-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
    .axis-name { font-size: 13px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bar-track { height: 6px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; }
    .axis-score { font-family: var(--font-mono); font-size: 13px; font-weight: 700; text-align: right; color: var(--text); }
    .evidence-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
    .ev-chip { font-family: var(--font-mono); font-size: 11px; padding: 2px 7px; border-radius: 4px; background: var(--card); border: 1px solid var(--border); color: var(--text-muted); }
    .ev-chip strong { color: var(--text); font-weight: 600; }
    .ev-label { font-size: 10.5px; font-weight: 600; color: var(--accent); text-transform: uppercase; letter-spacing: 0.04em; align-self: center; margin-right: 2px; }
    .tool-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .tool-card { border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; background: var(--bg-subtle); display: flex; flex-direction: column; gap: 6px; }
    .tool-card.not-detected { opacity: 0.56; border-style: dashed; }
    .tool-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .tool-name { font-size: 12.5px; font-weight: 600; display: flex; align-items: center; gap: 6px; }
    .tool-kind { font-family: var(--font-mono); font-size: 10px; padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border); color: var(--text-dim); }
    .tool-status { font-family: var(--font-mono); font-size: 11px; color: var(--accent); font-weight: 600; }
    .tool-card.not-detected .tool-status { color: var(--text-dim); font-weight: 500; }
    .tool-meta-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--text-muted); }
    .tool-tier { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-dim); }
    .spectrum-bar { display: flex; height: 18px; border-radius: 6px; overflow: hidden; border: 1px solid var(--border); margin-bottom: 10px; }
    .spectrum-seg { height: 100%; }
    .legend-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px 10px; margin-bottom: 14px; }
    .legend-item { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-muted); }
    .legend-left { display: flex; align-items: center; gap: 6px; }
    .legend-swatch { width: 9px; height: 9px; border-radius: 2px; flex-shrink: 0; }
    .legend-val { font-family: var(--font-mono); color: var(--text); font-weight: 600; }
    .eff-list { border-top: 1px solid var(--border); padding-top: 12px; display: flex; flex-direction: column; gap: 10px; }
    .eff-item { display: flex; flex-direction: column; gap: 4px; }
    .eff-head { display: flex; align-items: baseline; justify-content: space-between; font-size: 12px; }
    .eff-label { color: var(--text); font-weight: 500; }
    .eff-val { font-family: var(--font-mono); font-weight: 700; color: var(--accent); }
    .eff-note { font-size: 11px; color: var(--text-dim); }
    .heatmap-scroll { overflow-x: auto; padding-bottom: 4px; }
    .heatmap-grid { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 13px); gap: 3px; width: max-content; }
    .hm-cell { width: 13px; height: 13px; border-radius: 3px; background: var(--heat-0); }
    .hm-cell[data-level="1"] { background: var(--heat-1); }
    .hm-cell[data-level="2"] { background: var(--heat-2); }
    .hm-cell[data-level="3"] { background: var(--heat-3); }
    .hm-cell[data-level="4"] { background: var(--heat-4); }
    .hm-cell:hover { outline: 1px solid var(--text); }
    .hm-footer { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; font-size: 11.5px; color: var(--text-muted); flex-wrap: wrap; gap: 8px; }
    .hm-scale { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-dim); }
    .hm-scale span.box { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
    .harness-rows { display: flex; flex-direction: column; gap: 8px; }
    .harness-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding-bottom: 7px; border-bottom: 1px solid var(--border); font-size: 12px; }
    .harness-row:last-child { border-bottom: 0; padding-bottom: 0; }
    .harness-k { color: var(--text-muted); flex-shrink: 0; }
    .harness-v { font-family: var(--font-mono); font-size: 11.5px; color: var(--text); text-align: right; }
    .badge-bar { margin-top: 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .badge-preview-box { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .privacy-note { font-size: 11.5px; color: var(--text-dim); margin-top: 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .tooltip { position: fixed; pointer-events: none; background: #0d1016; color: #f3f4f6; border: 1px solid #313847; border-radius: 6px; padding: 5px 8px; font-family: var(--font-mono); font-size: 11px; box-shadow: var(--shadow); z-index: 90; display: none; white-space: nowrap; }
    .modal-backdrop { position: fixed; inset: 0; background: rgba(5, 7, 10, 0.72); display: none; align-items: center; justify-content: center; padding: 18px; z-index: 100; }
    .modal-backdrop.open { display: flex; }
    .modal { width: 100%; max-width: 720px; max-height: 84vh; background: var(--card); border: 1px solid var(--border-strong); border-radius: 12px; box-shadow: var(--shadow); display: flex; flex-direction: column; overflow: hidden; }
    .modal-head { padding: 12px 16px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .modal-title { font-size: 14px; font-weight: 700; margin: 0; }
    .modal-guarantees { padding: 10px 16px; background: var(--accent-soft); border-bottom: 1px solid var(--border); font-size: 12px; color: var(--accent); display: flex; gap: 14px; flex-wrap: wrap; font-weight: 600; }
    .modal-body { padding: 14px 16px; overflow: auto; background: var(--bg); }
    .modal-body pre { margin: 0; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.55; color: var(--text); white-space: pre-wrap; word-break: break-word; }
    .modal-foot { padding: 10px 16px; border-top: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--text-dim); gap: 8px; flex-wrap: wrap; }
    @media (max-width: 960px) { .grid-hero, .grid-2, .grid-bottom { grid-template-columns: 1fr; } }
    @media (max-width: 600px) { .tool-grid, .legend-grid { grid-template-columns: 1fr; } .axis-top { grid-template-columns: 1fr 44px; } .axis-top .bar-track { grid-column: 1 / -1; order: 3; } }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand-group">
        <span class="logo"><span class="logo-dot"></span>aifolio</span>
        <span class="handle-pill" id="handlePill">/@local-scan</span>
        <span class="verified-badge">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 1.5L13.5 4V8C13.5 11.2 11.2 13.7 8 14.5C4.8 13.7 2.5 11.2 2.5 8V4L8 1.5Z" stroke="currentColor" stroke-width="1.5"/>
            <path d="M5.5 8.1L7.2 9.8L10.6 6.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span data-i18n="verified">Local Scan Verified</span>
        </span>
      </div>
      <div class="controls">
        <div class="btn-seg" role="group" aria-label="Language switch">
          <button type="button" id="langEn">EN</button>
          <button type="button" id="langKo">KO</button>
        </div>
        <button type="button" class="btn" id="themeBtn" data-i18n="themeLight">Light</button>
        <button type="button" class="btn btn-primary" id="auditBtn" data-i18n="viewJson">Inspect Anonymized JSON</button>
        <button type="button" class="btn" id="printBtn" data-i18n="exportPdf">PDF</button>
      </div>
    </header>

    <section class="profile-strip">
      <div class="profile-main">
        <div class="avatar" id="avatarInitials" aria-hidden="true">AI</div>
        <div>
          <div class="profile-name-row">
            <h1 class="profile-name" id="displayName">Local Developer</h1>
            <span class="archetype-badge" id="archetypeBadge"></span>
          </div>
          <div class="profile-sub" id="profileSub"></div>
        </div>
      </div>
      <div class="cli-pill">
        <span>$</span>
        <code>npx aifolio</code>
        <button type="button" id="copyCliBtn" data-i18n="copy">Copy</button>
      </div>
    </section>

    <section class="grid grid-hero">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="radarTitle">Capability Profile</h2>
          <span class="card-meta" id="radarWindow"></span>
        </div>
        <div class="radar-wrap">
          <svg id="radarSvg" viewBox="0 0 320 265" width="100%" style="max-width:320px;" aria-label="5-axis AI capability radar chart"></svg>
          <div class="radar-score-line">
            <div>
              <span data-i18n="overallLabel">Composite Score</span>
              <div class="radar-hint" id="radarHint" data-i18n="radarHint">Click or hover an axis to highlight evidence</div>
            </div>
            <span class="overall-num" id="overallScore"></span>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="axesTitle">Evidence-First Score Breakdown</h2>
          <span class="card-meta" data-i18n="axesMeta">Every score shows local proof</span>
        </div>
        <div class="axis-list" id="axisList"></div>
      </div>
    </section>

    <section class="grid grid-2">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="toolsTitle">AI Tool Ecosystem (8 Adapters)</h2>
          <span class="card-meta" id="toolsDetected"></span>
        </div>
        <div class="tool-grid" id="toolGrid"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="spectrumTitle">Work Spectrum &amp; Efficiency</h2>
          <span class="card-meta" data-i18n="spectrumMeta">Deterministic local tags</span>
        </div>
        <div class="spectrum-bar" id="spectrumBar"></div>
        <div class="legend-grid" id="spectrumLegend"></div>
        <div class="eff-list" id="effList"></div>
      </div>
    </section>

    <section class="grid grid-bottom">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="heatmapTitle">26-Week AI Engineering Rhythm</h2>
          <span class="card-meta" id="heatmapSummary"></span>
        </div>
        <div class="heatmap-scroll">
          <div class="heatmap-grid" id="heatmapGrid" aria-label="26-week activity heatmap"></div>
        </div>
        <div class="hm-footer">
          <span data-i18n="heatmapNote">Session intensity buckets only · No private commit messages</span>
          <div class="hm-scale">
            <span data-i18n="less">Less</span>
            <span class="box" style="background:var(--heat-0)"></span>
            <span class="box" style="background:var(--heat-1)"></span>
            <span class="box" style="background:var(--heat-2)"></span>
            <span class="box" style="background:var(--heat-3)"></span>
            <span class="box" style="background:var(--heat-4)"></span>
            <span data-i18n="more">More</span>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title" data-i18n="harnessTitle">Harness &amp; Environment Stack</h2>
          <span class="card-meta" data-i18n="harnessMeta">Names anonymized</span>
        </div>
        <div class="harness-rows" id="harnessRows"></div>
      </div>
    </section>

    <section class="card badge-bar">
      <div class="badge-preview-box">
        <div>
          <div class="card-title" data-i18n="badgeTitle">GitHub README Badge</div>
          <div class="card-meta" data-i18n="badgeSub">Generated directly from local anonymized scan</div>
        </div>
        <div>${badgeSvg}</div>
      </div>
      <div class="controls">
        <button type="button" class="btn" id="copyBadgeBtn" data-i18n="copyMd">Copy Markdown</button>
      </div>
    </section>

    <div class="privacy-note">
      <span id="privacyFooter"></span>
      <span class="card-meta" id="hashFooter"></span>
    </div>
  </div>

  <div class="tooltip" id="tooltip"></div>

  <div class="modal-backdrop" id="auditModal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal">
      <div class="modal-head">
        <h3 class="modal-title" id="modalTitle" data-i18n="modalTitle">Anonymized Payload (Privacy Audit)</h3>
        <button type="button" class="btn" id="closeModalBtn" data-i18n="close">Close</button>
      </div>
      <div class="modal-guarantees">
        <span data-i18n="g1">✓ Prompts: 0</span>
        <span data-i18n="g2">✓ Source code: 0</span>
        <span data-i18n="g3">✓ Repo names &amp; paths: 0</span>
        <span id="costGuarantee"></span>
      </div>
      <div class="modal-body">
        <pre id="jsonPayload"></pre>
      </div>
      <div class="modal-foot">
        <span id="modalFoot"></span>
        <button type="button" class="btn btn-primary" id="copyJsonBtn" data-i18n="copyJson">Copy JSON</button>
      </div>
    </div>
  </div>

  <script>
    const PAYLOAD = ${embeddedPayload};
    const META = ${embeddedMeta};
    const PAYLOAD_KB = "${payloadKb}";

    const I18N = {
      en: {
        verified: "Local Scan Verified",
        themeLight: "Light",
        themeDark: "Dark",
        viewJson: "Inspect Anonymized JSON",
        exportPdf: "PDF",
        copy: "Copy",
        copied: "Copied!",
        radarTitle: "Capability Profile",
        overallLabel: "Composite Score",
        radarHint: "Click or hover an axis to highlight evidence",
        axesTitle: "Evidence-First Score Breakdown",
        axesMeta: "Every score shows local proof",
        proofLabel: "Evidence",
        toolsTitle: "AI Tool Ecosystem (8 Adapters)",
        notFound: "Not found",
        detectedNoSessions: "Config found",
        sessionsUnit: "sessions",
        spectrumTitle: "Work Spectrum & Efficiency",
        spectrumMeta: "Deterministic local tags",
        heatmapTitle: "26-Week AI Engineering Rhythm",
        heatmapNote: "Session intensity buckets only · No private commit messages",
        less: "Less",
        more: "More",
        harnessTitle: "Harness & Environment Stack",
        harnessMeta: "Names anonymized",
        badgeTitle: "GitHub README Badge",
        badgeSub: "Generated directly from local anonymized scan",
        copyMd: "Copy Markdown",
        modalTitle: "Anonymized Payload (Privacy Audit)",
        close: "Close",
        g1: "✓ Prompts: 0",
        g2: "✓ Source code: 0",
        g3: "✓ Repo names & paths: 0",
        copyJson: "Copy JSON",
        selectedPrefix: "Focused",
        noTokenData: "No token breakdown in detected tools"
      },
      ko: {
        verified: "로컬 스캔 확인됨",
        themeLight: "라이트",
        themeDark: "다크",
        viewJson: "익명 JSON 감사 보기",
        exportPdf: "PDF 저장",
        copy: "복사",
        copied: "복사됨",
        radarTitle: "AI 역량 프로필",
        overallLabel: "종합 점수",
        radarHint: "축을 클릭·올려 우측 근거 강조",
        axesTitle: "근거 기반 5축 분석",
        axesMeta: "모든 점수 옆에 로컬 근거 표시",
        proofLabel: "근거",
        toolsTitle: "AI 도구 생태계 (8종 어댑터)",
        notFound: "미감지",
        detectedNoSessions: "설정 감지됨",
        sessionsUnit: "세션",
        spectrumTitle: "작업 스펙트럼 · 운영 효율",
        spectrumMeta: "로컬 규칙 기반 분류",
        heatmapTitle: "26주 AI 엔지니어링 활동",
        heatmapNote: "일별 활동 강도 버킷만 반영 · 비공개 커밋 메시지 제외",
        less: "적음",
        more: "많음",
        harnessTitle: "하네스 · 환경 구성 요약",
        harnessMeta: "사설 이름 익명화",
        badgeTitle: "GitHub README 배지",
        badgeSub: "로컬 익명 스캔 결과로 직접 생성",
        copyMd: "마크다운 복사",
        modalTitle: "익명 페이로드 (프라이버시 감사)",
        close: "닫기",
        g1: "✓ 프롬프트 원문: 0건",
        g2: "✓ 소스코드 조각: 0건",
        g3: "✓ 레포명·경로: 0건",
        copyJson: "JSON 복사",
        selectedPrefix: "선택됨",
        noTokenData: "감지된 도구에 토큰 기록 없음"
      }
    };

    const AXIS_META = [
      { id: "harness", shortEn: "Harness", shortKo: "하네스", nameEn: "Harness & Environment Design", nameKo: "하네스 · 환경 설계력", color: "#6ee7b7" },
      { id: "agentic", shortEn: "Agentic", shortKo: "에이전트", nameEn: "Agentic Depth & Orchestration", nameKo: "에이전트 활용 깊이", color: "#60a5fa" },
      { id: "efficiency", shortEn: "Efficiency", shortKo: "효율성", nameEn: "Context & Cost Efficiency", nameKo: "컨텍스트 · 토큰 효율성", color: "#a78bfa" },
      { id: "spectrum", shortEn: "Spectrum", shortKo: "스펙트럼", nameEn: "Engineering Work Spectrum", nameKo: "작업 스펙트럼 균형도", color: "#fbbf24" },
      { id: "consistency", shortEn: "Mastery", shortKo: "숙련도", nameEn: "Consistency & Multi-Tool Mastery", nameKo: "지속성 · 다중 도구 숙련도", color: "#34d399" }
    ];

    let lang = META.initialLang === "ko" ? "ko" : "en";
    let activeAxis = "harness";

    function t(key) { return (I18N[lang] && I18N[lang][key]) || key; }
    function esc(s) {
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function getEvidenceChips(axisId) {
      const ev = PAYLOAD.axes[axisId].evidence;
      if (axisId === "harness") {
        const cats = Array.isArray(ev.mcpCategories) && ev.mcpCategories.length ? " (" + ev.mcpCategories.join(", ") + ")" : "";
        return lang === "en"
          ? [["Instructions", ev.instructionFiles], ["Skills", ev.customSkills], ["MCP", String(ev.mcpCount) + cats], ["Hooks", ev.hooks]]
          : [["지침 파일", ev.instructionFiles + "개"], ["커스텀 스킬", ev.customSkills + "개"], ["MCP", String(ev.mcpCount) + "개" + cats], ["Hook", ev.hooks + "개"]];
      }
      if (axisId === "agentic") {
        return lang === "en"
          ? [["Avg steps/task", ev.avgStepsPerTask], ["Plan mode", ev.planModePct + "%"], ["Subagent", ev.subagentPct + "%"], ["Verify loop", ev.verifyLoopPct + "%"]]
          : [["작업당 도구 단계", ev.avgStepsPerTask + "회"], ["Plan 모드", ev.planModePct + "%"], ["서브에이전트", ev.subagentPct + "%"], ["검증 루프", ev.verifyLoopPct + "%"]];
      }
      if (axisId === "efficiency") {
        const cache = typeof ev.cacheHitPct === "number" ? ev.cacheHitPct + "%" : "N/A";
        const focus = typeof ev.focusedSessionPct === "number" ? ev.focusedSessionPct + "%" : "N/A";
        return lang === "en"
          ? [["Cache hit", cache], ["Fast / Frontier", ev.fastTierPct + "% / " + ev.frontierTierPct + "%"], ["Focused sessions", focus]]
          : [["캐시 적중률", cache], ["경량 / 상위 모델", ev.fastTierPct + "% / " + ev.frontierTierPct + "%"], ["집중 세션", focus]];
      }
      if (axisId === "spectrum") {
        return lang === "en"
          ? [["Active areas", ev.activeAreas], ["Test & verify", ev.testVerifyPct + "%"], ["Debug & refactor", ev.debugRefactorPct + "%"]]
          : [["활용 영역", ev.activeAreas], ["테스트 · 검증", ev.testVerifyPct + "%"], ["디버깅 · 리팩토링", ev.debugRefactorPct + "%"]];
      }
      const deltaStr = (ev.sixMonthDelta >= 0 ? "+" : "") + ev.sixMonthDelta;
      return lang === "en"
        ? [["Active tools", ev.activeTools], ["CLI + IDE", ev.cliAndIdeHybrid ? "Yes" : "No"], ["Active days", ev.activeDays], ["Trend", deltaStr]]
        : [["활성 도구", ev.activeTools], ["CLI + IDE", ev.cliAndIdeHybrid ? "병행" : "단일"], ["활동 일수", ev.activeDays + "일"], ["추이", deltaStr]];
    }

    function applyStaticI18n() {
      document.documentElement.lang = lang;
      document.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.getAttribute("data-i18n");
        if (I18N[lang][key]) el.textContent = I18N[lang][key];
      });
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      document.getElementById("themeBtn").textContent = isDark ? t("themeLight") : t("themeDark");
      document.getElementById("langEn").classList.toggle("active", lang === "en");
      document.getElementById("langKo").classList.toggle("active", lang === "ko");
      document.getElementById("handlePill").textContent = "/@" + META.handle;
      document.getElementById("displayName").textContent = META.displayName;
      document.getElementById("archetypeBadge").textContent = META.archetypes[PAYLOAD.archetype][lang];
      const genDate = PAYLOAD.generatedAt.slice(0, 10);
      document.getElementById("profileSub").textContent = lang === "en"
        ? "Window: " + PAYLOAD.window + " · " + PAYLOAD.totalSessions + " sessions · Scanned " + genDate
        : "분석 기간: " + PAYLOAD.window + " · 총 " + PAYLOAD.totalSessions + "세션 · " + genDate + " 스캔";
      document.getElementById("radarWindow").textContent = PAYLOAD.window + (lang === "en" ? " · 5 Axes" : " · 5개 축");
      document.getElementById("overallScore").innerHTML = PAYLOAD.overallScore + '<span style="font-size:12px;color:var(--text-dim);font-weight:500;"> / 100</span>';
      document.getElementById("toolsDetected").textContent = lang === "en"
        ? PAYLOAD.detectedToolCount + " / 8 detected · " + PAYLOAD.totalSessions + " sessions"
        : PAYLOAD.detectedToolCount + " / 8 감지 · " + PAYLOAD.totalSessions + " 세션";
      document.getElementById("heatmapSummary").textContent = lang === "en"
        ? PAYLOAD.activity.activeDays + " active days · " + PAYLOAD.activity.streakDays + "-day streak (max " + PAYLOAD.activity.longestStreak + ")"
        : PAYLOAD.activity.activeDays + "일 활동 · " + PAYLOAD.activity.streakDays + "일 연속 (최장 " + PAYLOAD.activity.longestStreak + "일)";
      document.getElementById("privacyFooter").textContent = lang === "en"
        ? "0 source snippets · 0 prompts · 0 repo names · 0 raw MCP names. Aggregated summary only (" + PAYLOAD_KB + " KB JSON)."
        : "소스코드 0 · 프롬프트 원문 0 · 레포명 0 · 사설 MCP 이름 0. 집계 요약(" + PAYLOAD_KB + " KB JSON)만 포함됩니다.";
      document.getElementById("hashFooter").textContent = "cli v" + PAYLOAD.cliVersion + " · schema v" + PAYLOAD.schemaVersion + " · " + PAYLOAD.integrityHash.slice(0, 18) + "...";
      document.getElementById("costGuarantee").textContent = lang === "en"
        ? (PAYLOAD.privacy.costAndTokensHidden ? "✓ Cost/tokens hidden: ON" : "• Token bucket shown")
        : (PAYLOAD.privacy.costAndTokensHidden ? "✓ 비용·토큰 숨김: 켜짐" : "• 토큰 규모 버킷 표시");
      document.getElementById("modalFoot").textContent = lang === "en"
        ? "This exact " + PAYLOAD_KB + " KB summary is the entire output generated by aifolio."
        : "aifolio가 생성하는 전체 데이터는 위 " + PAYLOAD_KB + " KB 요약이 전부입니다.";
    }

    function renderRadar() {
      const svg = document.getElementById("radarSvg");
      const cx = 160, cy = 132, r = 84;
      const n = AXIS_META.length;
      const angleAt = (i) => (-Math.PI / 2) + (i * 2 * Math.PI / n);
      const pt = (i, frac) => [cx + Math.cos(angleAt(i)) * r * frac, cy + Math.sin(angleAt(i)) * r * frac];
      const parts = [];
      [0.25, 0.5, 0.75, 1].forEach((lvl) => {
        const poly = AXIS_META.map((_, i) => pt(i, lvl).join(",")).join(" ");
        parts.push('<polygon points="' + poly + '" fill="none" stroke="var(--border-strong)" stroke-width="1" stroke-opacity="' + (lvl === 1 ? 0.9 : 0.45) + '"/>');
      });
      AXIS_META.forEach((_, i) => {
        const [x, y] = pt(i, 1);
        parts.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + x + '" y2="' + y + '" stroke="var(--border)" stroke-width="1"/>');
      });
      const scorePoly = AXIS_META.map((a, i) => pt(i, PAYLOAD.axes[a.id].score / 100).join(",")).join(" ");
      parts.push('<polygon points="' + scorePoly + '" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2"/>');
      AXIS_META.forEach((a, i) => {
        const sc = PAYLOAD.axes[a.id].score;
        const [x, y] = pt(i, sc / 100);
        const [lx, ly] = pt(i, 1.24);
        const isAct = a.id === activeAxis;
        parts.push('<circle class="radar-node" data-axis="' + a.id + '" cx="' + x + '" cy="' + y + '" r="' + (isAct ? 6 : 4) + '" fill="' + (isAct ? a.color : "var(--card)") + '" stroke="' + a.color + '" stroke-width="2"/>');
        const anchor = Math.abs(lx - cx) < 12 ? "middle" : (lx > cx ? "start" : "end");
        const labelText = (lang === "en" ? a.shortEn : a.shortKo) + " " + sc;
        parts.push('<text class="radar-label ' + (isAct ? "active" : "") + '" data-axis="' + a.id + '" x="' + lx + '" y="' + (ly + 4) + '" text-anchor="' + anchor + '">' + esc(labelText) + "</text>");
      });
      svg.innerHTML = parts.join("");
      svg.querySelectorAll("[data-axis]").forEach((el) => {
        el.addEventListener("mouseenter", () => setActiveAxis(el.getAttribute("data-axis")));
        el.addEventListener("click", () => setActiveAxis(el.getAttribute("data-axis")));
      });
    }

    function renderAxes() {
      const container = document.getElementById("axisList");
      container.innerHTML = AXIS_META.map((a) => {
        const sc = PAYLOAD.axes[a.id].score;
        const chips = getEvidenceChips(a.id).map(([k, v]) => '<span class="ev-chip">' + esc(k) + ": <strong>" + esc(v) + "</strong></span>").join("");
        return '<div class="axis-row ' + (a.id === activeAxis ? "active" : "") + '" data-axis="' + a.id + '" tabindex="0">' +
          '<div class="axis-top">' +
          '<div class="axis-name-wrap"><span class="axis-dot" style="background:' + a.color + '"></span><span class="axis-name">' + esc(lang === "en" ? a.nameEn : a.nameKo) + "</span></div>" +
          '<div class="bar-track"><div class="bar-fill" style="width:' + sc + "%;background:" + a.color + '"></div></div>' +
          '<div class="axis-score">' + sc + "</div></div>" +
          '<div class="evidence-chips"><span class="ev-label">' + esc(t("proofLabel")) + "</span>" + chips + "</div></div>";
      }).join("");
      container.querySelectorAll(".axis-row").forEach((row) => {
        row.addEventListener("mouseenter", () => setActiveAxis(row.getAttribute("data-axis")));
        row.addEventListener("click", () => setActiveAxis(row.getAttribute("data-axis")));
      });
    }

    function setActiveAxis(axisId) {
      if (!axisId || axisId === activeAxis) return;
      activeAxis = axisId;
      const found = AXIS_META.find((a) => a.id === axisId);
      if (found) {
        document.getElementById("radarHint").textContent = t("selectedPrefix") + ": " + (lang === "en" ? found.nameEn : found.nameKo) + " (" + PAYLOAD.axes[axisId].score + ")";
      }
      renderRadar();
      document.querySelectorAll(".axis-row").forEach((row) => row.classList.toggle("active", row.getAttribute("data-axis") === activeAxis));
    }

    function renderTools() {
      document.getElementById("toolGrid").innerHTML = PAYLOAD.tools.map((tool) => {
        const status = tool.sessions > 0
          ? tool.sessions + " " + t("sessionsUnit") + " · " + tool.share + "%"
          : (tool.detected ? t("detectedNoSessions") : t("notFound"));
        const modes = tool.modes.length ? tool.modes.join(" · ") : (tool.detected ? "Detected" : "Adapter ready");
        const totalTier = tool.modelTiers.frontier + tool.modelTiers.balanced + tool.modelTiers.fast;
        const tierStr = totalTier > 0
          ? "F:" + Math.round((tool.modelTiers.frontier / totalTier) * 100) + "% B:" + Math.round((tool.modelTiers.balanced / totalTier) * 100) + "% S:" + Math.round((tool.modelTiers.fast / totalTier) * 100) + "%"
          : "—";
        const barW = Math.min(100, tool.share * 1.5);
        return '<div class="tool-card ' + (tool.detected ? "" : "not-detected") + '">' +
          '<div class="tool-head"><span class="tool-name">' + esc(tool.name) + '<span class="tool-kind">' + esc(tool.kind) + '</span></span><span class="tool-status">' + esc(status) + "</span></div>" +
          '<div class="bar-track"><div class="bar-fill" style="width:' + barW + '%;background:var(--accent)"></div></div>' +
          '<div class="tool-meta-row"><span>' + esc(modes) + '</span><span class="tool-tier">' + esc(tierStr) + "</span></div></div>";
      }).join("");
    }

    function renderSpectrum() {
      const items = [
        { en: "Feature Build", ko: "기능 구현", pct: PAYLOAD.spectrum.feature, color: "#6ee7b7" },
        { en: "Debug / Fix", ko: "디버깅 · 수정", pct: PAYLOAD.spectrum.debug, color: "#60a5fa" },
        { en: "Test & Verify", ko: "테스트 · 검증", pct: PAYLOAD.spectrum.testVerify, color: "#a78bfa" },
        { en: "Refactoring", ko: "리팩토링", pct: PAYLOAD.spectrum.refactor, color: "#fbbf24" },
        { en: "Design / Review", ko: "설계 · 리뷰 · 문서", pct: PAYLOAD.spectrum.designReview, color: "#f472b6" }
      ];
      document.getElementById("spectrumBar").innerHTML = items.map((s) =>
        '<div class="spectrum-seg" style="width:' + s.pct + "%;background:" + s.color + '" title="' + esc((lang === "en" ? s.en : s.ko) + ": " + s.pct + "%") + '"></div>'
      ).join("");
      document.getElementById("spectrumLegend").innerHTML = items.map((s) =>
        '<div class="legend-item"><span class="legend-left"><span class="legend-swatch" style="background:' + s.color + '"></span>' + esc(lang === "en" ? s.en : s.ko) + '</span><span class="legend-val">' + s.pct + "%</span></div>"
      ).join("");

      const eff = PAYLOAD.efficiency;
      const effItems = [
        {
          en: "Cache Hit Ratio", ko: "프롬프트 캐시 적중률",
          val: eff.cacheHitRatio !== null ? Math.round(eff.cacheHitRatio * 100) + "%" : "N/A",
          pct: eff.cacheHitRatio !== null ? Math.round(eff.cacheHitRatio * 100) : 0,
          note: eff.tokenDataAvailable ? (lang === "en" ? "Cacheable prompt turns" : "토큰 기록 제공 도구 집계") : t("noTokenData")
        },
        {
          en: "Verification Loop Rate", ko: "수정 후 검증 루프 비율",
          val: eff.verifyLoopRatio !== null ? Math.round(eff.verifyLoopRatio * 100) + "%" : "N/A",
          pct: eff.verifyLoopRatio !== null ? Math.round(eff.verifyLoopRatio * 100) : 0,
          note: lang === "en" ? "Edits followed by test / typecheck / build" : "수정 후 테스트·타입체크·빌드 이어 실행"
        },
        {
          en: "Avg Multi-Step Depth", ko: "작업당 평균 도구 호출 깊이",
          val: eff.avgStepsPerTask !== null ? eff.avgStepsPerTask + (lang === "en" ? " steps" : "회") : "N/A",
          pct: eff.avgStepsPerTask !== null ? Math.min(100, Math.round(eff.avgStepsPerTask * 10)) : 0,
          note: lang === "en" ? "Tool invocations per task session" : "세션당 평균 도구 실행 횟수"
        }
      ];
      if (eff.totalTokensBucket) {
        effItems.push({
          en: "Total Token Volume", ko: "총 토큰 규모(버킷)",
          val: eff.totalTokensBucket, pct: 100,
          note: lang === "en" ? "Enabled via --show-cost" : "--show-cost 옵션으로 표시"
        });
      }
      document.getElementById("effList").innerHTML = effItems.map((item) =>
        '<div class="eff-item"><div class="eff-head"><span class="eff-label">' + esc(lang === "en" ? item.en : item.ko) + '</span><span class="eff-val">' + esc(item.val) + '</span></div>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + item.pct + '%;background:var(--accent-2)"></div></div>' +
        '<div class="eff-note">' + esc(item.note) + "</div></div>"
      ).join("");
    }

    function renderHarness() {
      const h = PAYLOAD.harness;
      const rows = [
        [lang === "en" ? "Instruction files" : "지침 파일", h.instructionFiles + (h.instructionTypes.length ? " (" + h.instructionTypes.join(" · ") + ")" : "")],
        [lang === "en" ? "Custom skills" : "커스텀 스킬", String(h.customSkills)],
        [lang === "en" ? "MCP categories" : "MCP 분류", h.mcpCategories.length ? h.mcpCategories.join(" · ") + " (" + h.mcpCount + ")" : "0"],
        [lang === "en" ? "Hooks & guardrails" : "Hook · 가드레일", String(h.hooks)],
        [lang === "en" ? "Plugins enabled" : "활성 플러그인", String(h.plugins)]
      ];
      if (PAYLOAD.gitCrossCheck && PAYLOAD.gitCrossCheck.enabled) {
        rows.push([
          lang === "en" ? "Git cross-check" : "Git 메타데이터 교차",
          PAYLOAD.gitCrossCheck.commitCount + " commits · " + Math.round(PAYLOAD.gitCrossCheck.testFileChangeRatio * 100) + "% tests"
        ]);
      }
      document.getElementById("harnessRows").innerHTML = rows.map(([k, v]) =>
        '<div class="harness-row"><span class="harness-k">' + esc(k) + '</span><span class="harness-v">' + esc(v) + "</span></div>"
      ).join("");
    }

    function renderHeatmap() {
      const grid = document.getElementById("heatmapGrid");
      const tooltip = document.getElementById("tooltip");
      grid.innerHTML = PAYLOAD.activity.buckets.map((b) =>
        '<div class="hm-cell" data-level="' + b.level + '" data-date="' + esc(b.date) + '" data-sessions="' + b.sessions + '"></div>'
      ).join("");
      grid.querySelectorAll(".hm-cell").forEach((cell) => {
        cell.addEventListener("mouseenter", (e) => {
          const dt = cell.getAttribute("data-date");
          const s = cell.getAttribute("data-sessions");
          tooltip.textContent = lang === "en" ? dt + " · " + s + " sessions" : dt + " · " + s + " 세션";
          tooltip.style.display = "block";
          tooltip.style.left = (e.clientX + 12) + "px";
          tooltip.style.top = (e.clientY - 28) + "px";
        });
        cell.addEventListener("mousemove", (e) => {
          tooltip.style.left = (e.clientX + 12) + "px";
          tooltip.style.top = (e.clientY - 28) + "px";
        });
        cell.addEventListener("mouseleave", () => { tooltip.style.display = "none"; });
      });
    }

    function renderAll() {
      applyStaticI18n();
      renderRadar();
      renderAxes();
      renderTools();
      renderSpectrum();
      renderHarness();
      renderHeatmap();
    }

    function flashCopy(btn, text, origKey) {
      navigator.clipboard?.writeText(text).catch(() => {});
      btn.textContent = t("copied");
      setTimeout(() => { btn.textContent = t(origKey); }, 1400);
    }

    document.getElementById("langEn").addEventListener("click", () => { lang = "en"; renderAll(); });
    document.getElementById("langKo").addEventListener("click", () => { lang = "ko"; renderAll(); });
    document.getElementById("themeBtn").addEventListener("click", () => {
      const html = document.documentElement;
      html.setAttribute("data-theme", html.getAttribute("data-theme") === "dark" ? "light" : "dark");
      applyStaticI18n();
    });
    document.getElementById("printBtn").addEventListener("click", () => window.print());
    document.getElementById("copyCliBtn").addEventListener("click", (e) => flashCopy(e.target, "npx aifolio --local", "copy"));
    document.getElementById("copyBadgeBtn").addEventListener("click", (e) =>
      flashCopy(e.target, "![aifolio](./aifolio-badge.svg)", "copyMd")
    );
    const modal = document.getElementById("auditModal");
    const jsonText = JSON.stringify(PAYLOAD, null, 2);
    document.getElementById("jsonPayload").textContent = jsonText;
    document.getElementById("auditBtn").addEventListener("click", () => modal.classList.add("open"));
    document.getElementById("closeModalBtn").addEventListener("click", () => modal.classList.remove("open"));
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("open"); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") modal.classList.remove("open"); });
    document.getElementById("copyJsonBtn").addEventListener("click", (e) => flashCopy(e.target, jsonText, "copyJson"));

    renderAll();
  </script>
</body>
</html>`;
}
