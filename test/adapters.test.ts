import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { antigravityAdapter } from "../src/adapters/antigravity.js";
import { claudeCodeAdapter } from "../src/adapters/claude-code.js";
import { codexAdapter } from "../src/adapters/codex.js";
import { copilotAdapter } from "../src/adapters/copilot.js";
import { cursorAdapter } from "../src/adapters/cursor.js";
import { geminiCliAdapter } from "../src/adapters/gemini-cli.js";
import { opencodeAdapter } from "../src/adapters/opencode.js";
import type { AdapterScanOptions } from "../src/adapters/types.js";
import { windsurfAdapter } from "../src/adapters/windsurf.js";

const tempDirs: string[] = [];

function makeSandbox(): { root: string; opts: AdapterScanOptions } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-test-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const appDataDir = path.join(root, "appdata");
  const localAppDataDir = path.join(root, "localappdata");
  const projDir = path.join(root, "project");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  return {
    root,
    opts: {
      homeDir,
      appDataDir,
      localAppDataDir,
      cutoffMs: Date.now() - 180 * 86_400_000,
      projectDirs: [projDir],
      platform: "win32",
      env: {},
    },
  };
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
}

async function createSqliteFixture(dbPath: string, ddlStatements: string[]): Promise<boolean> {
  try {
    const mod = (await import("node:sqlite" as string)) as {
      DatabaseSync: new (filePath: string) => { exec(sql: string): void; close(): void };
    };
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new mod.DatabaseSync(dbPath);
    for (const stmt of ddlStatements) db.exec(stmt);
    db.close();
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("8 tool adapters", () => {
  it("parses Claude Code sessions, harness, MCP categories, and verify loops", async () => {
    const { opts } = makeSandbox();
    const claudeDir = path.join(opts.homeDir, ".claude");
    fs.mkdirSync(path.join(claudeDir, "skills", "deploy-check"), { recursive: true });
    fs.writeFileSync(path.join(claudeDir, "CLAUDE.md"), "# rules\n");
    writeJson(path.join(claudeDir, "settings.json"), {
      hooks: { PreToolUse: [], PostToolUse: [] },
      enabledPlugins: { "plugin-a": true },
    });
    writeJson(path.join(opts.projectDirs[0], ".mcp.json"), {
      mcpServers: { my_private_gitlab: {}, internal_pg_db: {} },
    });

    const sessionFile = path.join(claudeDir, "projects", "proj-a", "sess-1.jsonl");
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    const nowIso = new Date().toISOString();
    const lines = [
      {
        type: "assistant",
        timestamp: nowIso,
        permissionMode: "plan",
        message: {
          id: "m1",
          model: "claude-opus-4-6",
          usage: { input_tokens: 100, cache_read_input_tokens: 400, output_tokens: 50 },
          content: [
            { type: "tool_use", name: "EnterPlanMode", input: {} },
            { type: "tool_use", name: "Edit", input: { file_path: "C:\\Users\\secret\\a.ts" } },
            { type: "tool_use", name: "Bash", input: { command: "pnpm vitest run" } },
            { type: "tool_use", name: "mcp__secret_browser__open", input: {} },
          ],
        },
      },
    ];
    fs.writeFileSync(sessionFile, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");

    // Subagent JSONL should NOT inflate top-level session count.
    const subagentFile = path.join(claudeDir, "projects", "proj-a", "subagents", "sub-1.jsonl");
    fs.mkdirSync(path.dirname(subagentFile), { recursive: true });
    fs.writeFileSync(
      subagentFile,
      JSON.stringify({
        type: "assistant",
        timestamp: nowIso,
        message: { id: "ms1", model: "claude-haiku-4-5", content: [] },
      }),
      "utf8"
    );

    const sig = await claudeCodeAdapter.scan(opts);
    expect(sig.detected).toBe(true);
    expect(sig.sessions).toBe(1);
    expect(sig.harness.customSkills).toBe(1);
    expect(sig.harness.hooks).toBe(2);
    expect(sig.harness.mcpCategories).toContain("git");
    expect(sig.harness.mcpCategories).toContain("database");
    expect(sig.harness.mcpCategories).toContain("browser");
    expect(sig.harness.mcpCount).toBeGreaterThanOrEqual(sig.harness.mcpCategories.length);
    expect(sig.agentic.planModeTasks).toBe(1);
    expect(sig.agentic.subagentTasks).toBeGreaterThanOrEqual(1);
    expect(sig.agentic.verifyAfterEditTasks).toBe(1);
    expect(sig.tokenUsage.cacheReadTokens).toBe(400);
    // Ensure raw private names/paths never leak into signal
    expect(JSON.stringify(sig)).not.toContain("my_private_gitlab");
    expect(JSON.stringify(sig)).not.toContain("C:\\Users\\secret");
  });

  it("parses Codex CLI JSONL sessions, token_count, and TOML MCP config", async () => {
    const { opts } = makeSandbox();
    const codexDir = path.join(opts.homeDir, ".codex");
    const sessPath = path.join(codexDir, "sessions", "2026", "12", "rollout-1.jsonl");
    fs.mkdirSync(path.dirname(sessPath), { recursive: true });
    fs.writeFileSync(path.join(codexDir, "AGENTS.md"), "# agents\n");
    fs.writeFileSync(path.join(codexDir, "config.toml"), '[mcp_servers.company_postgres]\ncommand = "node"\n');

    const nowIso = new Date().toISOString();
    const lines = [
      { type: "session_meta", timestamp: nowIso, payload: { id: "s1", multi_agent_version: "2" } },
      {
        type: "event_msg",
        timestamp: nowIso,
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 700, output_tokens: 200 } },
        },
      },
      { type: "response_item", timestamp: nowIso, payload: { type: "function_call", name: "apply_patch" } },
    ];
    fs.writeFileSync(sessPath, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
    const sessPath2 = path.join(codexDir, "sessions", "2026", "12", "rollout-2.jsonl");
    fs.writeFileSync(
      sessPath2,
      JSON.stringify({ type: "session_meta", timestamp: nowIso, payload: { id: "s2" } }),
      "utf8"
    );

    const sig = await codexAdapter.scan(opts);
    expect(sig.detected).toBe(true);
    expect(sig.sessions).toBe(2);
    expect(sig.modelTiers.balanced).toBe(2);
    expect(sig.harness.mcpCategories).toEqual(["database"]);
    expect(sig.tokenUsage.inputTokens).toBe(300);
    expect(sig.tokenUsage.cacheReadTokens).toBe(700);
    expect(sig.agentic.subagentTasks).toBe(1);
  });

  it("parses Gemini CLI chat JSON and settings MCP config", async () => {
    const { opts } = makeSandbox();
    const geminiDir = path.join(opts.homeDir, ".gemini");
    writeJson(path.join(geminiDir, "settings.json"), { mcpServers: { docs_server: {} } });
    writeJson(path.join(geminiDir, "tmp", "hash1", "chats", "session-1.json"), {
      sessionId: "g1",
      startTime: new Date().toISOString(),
      messages: [
        { type: "user", content: "DO NOT LEAK THIS SECRET PROMPT" },
        { type: "gemini", content: "ok", toolCalls: [{ name: "search" }] },
      ],
    });

    const sig = await geminiCliAdapter.scan(opts);
    expect(sig.detected).toBe(true);
    expect(sig.sessions).toBe(1);
    expect(sig.harness.mcpCategories).toEqual(["docs"]);
    expect(JSON.stringify(sig)).not.toContain("DO NOT LEAK");
  });

  it("parses Antigravity Orca transcripts and skills", async () => {
    const { opts } = makeSandbox();
    fs.mkdirSync(path.join(opts.homeDir, ".agents", "skills", "my-skill"), { recursive: true });
    writeJson(path.join(opts.homeDir, ".gemini", "antigravity", "mcp_config.json"), {
      mcpServers: { playwright_test: {} },
    });
    const transcript = path.join(
      opts.appDataDir,
      "orca",
      "agy-sessions",
      "s1",
      "brain",
      "b1",
      ".system_generated",
      "logs",
      "transcript.jsonl"
    );
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({ type: "USER_INPUT", created_at: new Date().toISOString(), content: "SECRET" }),
        JSON.stringify({ type: "TOOL_CALL", created_at: new Date().toISOString() }),
        JSON.stringify({ type: "SUBAGENT_RUN", created_at: new Date().toISOString() }),
      ].join("\n"),
      "utf8"
    );

    const sig = await antigravityAdapter.scan(opts);
    expect(sig.detected).toBe(true);
    expect(sig.sessions).toBe(1);
    expect(sig.agentic.subagentTasks).toBe(1);
    expect(JSON.stringify(sig)).not.toContain("SECRET");
  });

  it("parses Cursor, OpenCode, Copilot, and Windsurf SQLite fixtures safely", async () => {
    const { opts } = makeSandbox();
    const nowIso = new Date().toISOString();

    // Cursor rules + SQLite
    fs.mkdirSync(path.join(opts.projectDirs[0], ".cursor", "rules"), { recursive: true });
    fs.writeFileSync(path.join(opts.projectDirs[0], ".cursor", "rules", "base.mdc"), "rule");
    const cursorDb = path.join(opts.appDataDir, "Cursor", "User", "globalStorage", "state.vscdb");
    const hasNodeSqlite = await createSqliteFixture(cursorDb, [
      "CREATE TABLE cursorDiskKV (key TEXT, value TEXT);",
      "INSERT INTO cursorDiskKV VALUES ('composerData:abc', 'PRIVATE_COMPOSER_TEXT');",
      "CREATE TABLE ItemTable (key TEXT, value TEXT);",
      "INSERT INTO ItemTable VALUES ('aiService.generations', 'PRIVATE_GEN');",
    ]);

    const cursorSig = await cursorAdapter.scan(opts);
    expect(cursorSig.detected).toBe(true);
    expect(cursorSig.harness.instructionFiles).toBe(1);
    if (hasNodeSqlite) {
      expect(cursorSig.sessions).toBe(2);
      expect(JSON.stringify(cursorSig)).not.toContain("PRIVATE_COMPOSER_TEXT");
    }

    // OpenCode SQLite
    const openCodeDb = path.join(opts.localAppDataDir, "opencode", "opencode.db");
    await createSqliteFixture(openCodeDb, [
      "CREATE TABLE session (id TEXT, time_created INTEGER);",
      `INSERT INTO session VALUES ('oc1', ${Date.now()});`,
      "CREATE TABLE part (id TEXT);",
      "INSERT INTO part VALUES ('p1');",
    ]);
    const openCodeSig = await opencodeAdapter.scan(opts);
    if (hasNodeSqlite) {
      expect(openCodeSig.detected).toBe(true);
      expect(openCodeSig.sessions).toBe(1);
    }

    // Copilot SQLite (verifies prompt/response columns are never leaked)
    const copilotDb = path.join(
      opts.appDataDir,
      "Code",
      "User",
      "globalStorage",
      "github.copilot-chat",
      "session-store.db"
    );
    await createSqliteFixture(copilotDb, [
      "CREATE TABLE sessions (id TEXT, agent_name TEXT, created_at TEXT, summary TEXT);",
      `INSERT INTO sessions VALUES ('c1', 'explore', '${nowIso}', 'TOP_SECRET_SUMMARY');`,
      "CREATE TABLE turns (id INTEGER, session_id TEXT, user_message TEXT, assistant_response TEXT, timestamp TEXT);",
      `INSERT INTO turns VALUES (1, 'c1', 'TOP_SECRET_PROMPT', 'TOP_SECRET_REPLY', '${nowIso}');`,
      "CREATE TABLE checkpoints (id INTEGER);",
      "INSERT INTO checkpoints VALUES (1);",
    ]);
    const copilotSig = await copilotAdapter.scan(opts);
    if (hasNodeSqlite) {
      expect(copilotSig.detected).toBe(true);
      expect(copilotSig.sessions).toBe(1);
      expect(copilotSig.modes).toContain("Agent");
      const serialized = JSON.stringify(copilotSig);
      expect(serialized).not.toContain("TOP_SECRET_SUMMARY");
      expect(serialized).not.toContain("TOP_SECRET_PROMPT");
      expect(serialized).not.toContain("TOP_SECRET_REPLY");
    }

    // Windsurf SQLite + rules
    fs.writeFileSync(path.join(opts.projectDirs[0], ".windsurfrules"), "rules");
    const windsurfDb = path.join(opts.appDataDir, "Windsurf", "User", "globalStorage", "state.vscdb");
    await createSqliteFixture(windsurfDb, [
      "CREATE TABLE ItemTable (key TEXT, value TEXT);",
      "INSERT INTO ItemTable VALUES ('cascade.session.1', 'PRIVATE_WINDSURF');",
    ]);
    const windsurfSig = await windsurfAdapter.scan(opts);
    expect(windsurfSig.detected).toBe(true);
    expect(windsurfSig.harness.instructionFiles).toBe(1);
    if (hasNodeSqlite) {
      expect(windsurfSig.sessions).toBe(1);
      expect(JSON.stringify(windsurfSig)).not.toContain("PRIVATE_WINDSURF");
    }
  });
});
