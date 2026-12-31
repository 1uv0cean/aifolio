<p align="center">
  <img src="https://hyerok.com/aifolio/logo.png" alt="aifolio logo" width="88" height="88" />
</p>

# aifolio

Generate a **privacy-safe, self-reported AI coding workflow portfolio** from local coding-tool logs in one command.

> **Important provenance notice:** `aifolio` computes metrics locally on your machine. A checksum (`contentDigest`) checks internal consistency of the canonical payload only — it does **not** prove log origin, productivity, or hiring readiness. Treat portfolios as descriptive workflow summaries and conversation starters.

## Quick start

```bash
# Local offline summary (zero network calls)
npx aifolio --local

# Publish self-reported aggregates to hyerok.com/aifolio (one-click browser GitHub login; auto fallback to Device Flow)
npx aifolio --publish

# Force 8-digit GitHub Device Flow (for SSH/headless environments)
npx aifolio --device --publish

# Non-interactive CI/script publish (explicit consent required)
npx aifolio --publish --yes

# Exclude specific tools locally BEFORE aggregation or upload
npx aifolio --exclude-tool cursor --publish
```

## Supported tool adapters (8)

| Tool | Telemetry level | What is counted |
|---|---|---|
| Claude Code | `direct` | Event-time filtered JSONL sessions, deduplicated parent tool calls, plan/subagent/post-final-edit checks (`is_error === false` required for pass), token cache ratio, model tiers |
| Codex CLI | `direct` | Event-time filtered JSONL sessions, `turn_context` models, exact patch/edit/shell calls, delta-adjusted token usage (`.zst` archives counted as unparsed, never fabricated) |
| Antigravity | `direct` | Event-time filtered Orca `PLANNER_RESPONSE` model, tokens, and `tool_calls[]` (bare brain folders remain config-only inventory) |
| Gemini CLI | `direct` | Event-time filtered chat message/tool arrays and recorded model fields |
| Cursor | `metadata_only` | SQLite session/key inventory & nonempty rule files (never contributes to behavioral scores or shares) |
| GitHub Copilot | `metadata_only` | SQLite metadata session IDs & nonempty instruction files (never contributes to behavioral scores or shares) |
| OpenCode | `metadata_only` | SQLite session row count & MCP categories (never contributes to behavioral scores or shares) |
| Windsurf | `metadata_only` | SQLite key counts & nonempty rule files (never contributes to behavioral scores or shares) |

## Methodology v2.1

- **Closed V2.1 schema:** Strict validation enforces cross-field invariants, exact window spans, per-tool capability checks, and per-tool coverage counts so excluded tools never alter the public digest.
- **No fabricated or metadata-inflated metrics:** Metadata-only and config-only tools are tracked separately (`metadataSessions`, `inventoryHarness`) and never alter behavioral scores, direct shares, or `overallScore`.
- **Coverage-gated monotone scoring:** Composite scores (`0–100`) require **30+ direct sessions over 7+ days**, all 5 axes meeting minimum sample/coverage gates (30+ observations, >=80% classified calls for Work Spectrum, and >=80% verification outcome coverage when edits are checked), with no step-volume, tool-breadth, or unknown-outcome bonuses. Materially incomplete scans (`skippedUnreadable >= directSessions`) withhold `overallScore`.
- **Exact conservation:** Direct tool shares and work-spectrum percentages use largest-remainder rounding to sum to exact `100` (or `0`). Cache-read ratios explicitly record `turn_weighted_tool_mean`; token volume buckets record `largest_tool_bucket`.
- **Privacy by design:** Prompts, source code, file paths, repo names, emails, tokens, and raw MCP server names are never exported.

## Requirements & caching

- **Node.js `>=22.13.0 <23.0.0 || >=23.4.0`** (uses unflagged built-in read-only `node:sqlite`; optional `sql.js` fallback is intentionally **not** bundled to keep cold installs small).
- Local incremental aggregate cache is stored at `~/.aifolio/scan-cache-v5.json` as a local speed optimization keyed by opaque hashed file path + window + size/mtime/ctime + head/middle/tail 4 KiB sampled content fingerprint + future/reverse-clock invalidation (`--no-cache` to bypass, `--clear-cache` to delete v5 and legacy v1–v4 cache files). Publication (`--publish` and interactive `[u]` upload) always runs a fresh uncached scan before uploading.
- SQLite reads enforce a 100 MiB guard on both live open and fallback copy, refuse raw copies when a WAL sidecar is present/indeterminate, and keep temp copies inside app-private `~/.aifolio/tmp-sqlite` with explicit ownership metadata (`os.tmpdir()` is never swept).

## Options

```text
--publish              Sign in via GitHub (one-click browser, auto fallback to Device Flow) and upload aggregates
--device               Force 8-digit GitHub Device Flow instead of one-click browser sign-in
--endpoint <url>       Override HTTPS publish origin (default: https://hyerok.com)
--yes, -y              Explicitly confirm publish consent (required for non-interactive --publish)
--exclude-tool <id>    Exclude a tool locally before aggregation/upload (repeatable)
--logout               Revoke remote CLI token and remove local credentials
--no-cache             Disable incremental local aggregate cache
--clear-cache          Delete local scan cache and exit
--local                Save offline aifolio.html, aifolio-badge.svg, aifolio.json
--out <dir>            Output directory (default: ./aifolio-output)
--json                 Print payload JSON only to stdout
--period <window>      90d | 180d | 365d | all (default: 180d)
--lang <en|ko>         Initial HTML language (default: en)
--with-git             Include current-repo, all-author git stats (unscored)
--show-cost            Include coarse largest-tool token bucket (hidden by default)
```

## License

MIT
