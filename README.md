# aifolio

Generate an **evidence-first, privacy-safe AI engineering capability portfolio** from your local AI coding tool logs with a single command.

## Why aifolio?

Token counters only show *how much* you spent. **aifolio** measures *how well* you design and work with AI across 5 axes — with concrete local evidence beside every score:

1. **Harness & Environment Design** — instruction files (`CLAUDE.md`, `AGENTS.md`, `.cursor/rules`, etc.), custom skills, anonymized MCP categories, hooks/guardrails.
2. **Agentic Depth & Orchestration** — multi-step tool depth, plan mode usage, subagent/parallel calls, edit-then-verify loops.
3. **Context & Cost Efficiency** — prompt cache hit ratio, model tier routing (fast vs. frontier), session focus.
4. **Engineering Work Spectrum** — deterministic local classification across feature build, debug, test/verify, refactoring, and design/review.
5. **Consistency & Multi-Tool Mastery** — 26-week activity rhythm, active streak, CLI + IDE pairing, and 6-month trend.

## Privacy First (Zero Raw Content)

Nothing leaves your machine when running `--local`. Even when exporting JSON for publishing:

- **0** prompts or AI responses
- **0** source code snippets or diffs
- **0** file paths, repo names, or private URLs
- **0** raw MCP server names or credentials (automatically mapped to broad categories like `database`, `git`, `browser`, `docs`)
- Built-in `assertPrivacyClean()` gate blocks output if any path, secret, or forbidden key ever slips in.

## Supported AI Tools (8 Adapters)

| Tool | Kind | Local sources |
|---|---|---|
| Claude Code | CLI | `~/.claude/projects/*/*.jsonl`, `CLAUDE.md`, `skills/`, `settings.json`, `.mcp.json` |
| Codex CLI / Desktop | CLI | `~/.codex/sessions/**/*.jsonl`, `AGENTS.md`, `config.toml` |
| Cursor | IDE | `state.vscdb`, `.cursor/rules/*.mdc`, `.cursorrules`, `.cursor/mcp.json` |
| Gemini CLI | CLI | `~/.gemini/tmp/*/chats/session-*.{json,jsonl}`, `GEMINI.md`, `settings.json` |
| Antigravity | IDE | `~/.gemini/antigravity/*`, Orca session `transcript.jsonl`, `mcp_config.json`, skills |
| OpenCode | CLI | `opencode.db`, `opencode.json` |
| GitHub Copilot | IDE/CLI | `session-store.db` (metadata columns only), `~/.copilot/session-state/*/events.jsonl`, `hooks/` |
| Windsurf | IDE | `state.vscdb`, `.windsurfrules`, `.windsurf/rules/` |

## Usage

```bash
# Publish an anonymized portfolio to https://hyerok.com/aifolio/@<handle>
npx aifolio --publish

# Scan local tools and save offline HTML + README SVG badge + JSON
npx aifolio --local

# Customize output directory, window, language, and optional local git check
npx aifolio --local --out ./my-portfolio --period 180d --lang en --with-git

# Output anonymized JSON only
npx aifolio --json
```

Live sample: https://hyerok.com/aifolio/@demo

## License

MIT
