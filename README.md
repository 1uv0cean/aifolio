# aifolio

Generate a **privacy-safe, self-reported AI coding workflow portfolio** from local coding-tool logs in one command.

> **Important provenance notice:** `aifolio` computes metrics locally on your machine. A checksum (`contentDigest`) checks internal consistency only — it does **not** prove log origin, productivity, or hiring readiness. Treat portfolios as descriptive workflow summaries and conversation starters.

## Quick start

```bash
# Local offline summary (zero network calls)
npx aifolio --local

# Publish self-reported aggregates to hyerok.com/aifolio
npx aifolio --publish

# Exclude specific tools locally BEFORE aggregation or upload
npx aifolio --exclude-tool cursor --publish
```

## Supported tool adapters (8)

| Tool | Telemetry level | What is counted |
|---|---|---|
| Claude Code | `direct` | Unique JSONL sessions, deduplicated tool calls, plan/subagent/post-final-edit checks, token cache ratio, model tiers |
| Codex CLI | `direct` | Unique JSONL sessions, `turn_context` models, patch/shell calls, token deltas (`.zst` archives counted as unparsed, never fabricated) |
| Antigravity | `direct` | Orca `PLANNER_RESPONSE` model, tokens, and `tool_calls[]` (bare brain folders remain config-only inventory) |
| Gemini CLI | `direct` | Actual chat message/tool arrays and recorded model fields |
| Cursor | `metadata_only` | SQLite session/key inventory & nonempty rule files (no fabricated tool calls or scores) |
| GitHub Copilot | `metadata_only` | SQLite metadata session IDs & nonempty instruction files (no message text read) |
| OpenCode | `metadata_only` | SQLite session row count & MCP categories (no fabricated calls or ratios) |
| Windsurf | `metadata_only` | SQLite key counts & nonempty rule files (no fabricated calls or ratios) |

## Methodology v2.0

- **Closed V2 schema:** Strict validation forbids unknown keys at every depth; all outputs pass a secondary privacy scanner returning rule codes only.
- **No fabricated metrics:** Metadata-only and config-only tools never contribute to behavioral scores, model tiers, or spectrum percentages.
- **Eligibility threshold:** Composite scores (`0–100`) require at least **30 direct sessions across 7+ days** and all 5 axes populated; otherwise the output reports `N/A (insufficient_evidence)`.
- **Exact conservation:** Tool shares and work-spectrum percentages use largest-remainder rounding to sum to exact `100` (or `0`).
- **Privacy by design:** Prompts, source code, file paths, repo names, emails, tokens, and raw MCP server names are never exported.

## Requirements & caching

- **Node.js >= 22.5.0** (uses built-in read-only `node:sqlite`; optional `sql.js` fallback is intentionally **not** bundled to keep installs under 5 MiB).
- Local incremental aggregate cache is stored at `~/.aifolio/scan-cache-v2.json` with opaque hashed file keys (`--no-cache` to bypass, `--clear-cache` to delete).

## Options

```text
--publish              Sign in via GitHub Device Flow and upload aggregates
--endpoint <url>       Override HTTPS publish origin (default: https://hyerok.com)
--yes, -y              Skip interactive publish consent prompt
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
--show-cost            Include coarse token volume range bucket (hidden by default)
```

## License

MIT
