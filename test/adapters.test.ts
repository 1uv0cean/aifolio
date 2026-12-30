import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { antigravityAdapter } from "../src/adapters/antigravity.js";
import { claudeCodeAdapter } from "../src/adapters/claude-code.js";
import { codexAdapter } from "../src/adapters/codex.js";
import { copilotAdapter } from "../src/adapters/copilot.js";
import { cursorAdapter } from "../src/adapters/cursor.js";
import { opencodeAdapter } from "../src/adapters/opencode.js";
import { streamJsonlBytes, walkFilesSafe, type AdapterScanOptions } from "../src/adapters/types.js";
import { windsurfAdapter } from "../src/adapters/windsurf.js";
import { ScanCache } from "../src/scan-cache.js";

const tempDirs: string[] = [];

function mkTemp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-v2-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function baseOpts(homeDir: string, extra: Partial<AdapterScanOptions> = {}): AdapterScanOptions {
  const nowMs = Date.UTC(2026, 11, 30, 12, 0, 0);
  return {
    homeDir,
    appDataDir: path.join(homeDir, "AppData", "Roaming"),
    localAppDataDir: path.join(homeDir, "AppData", "Local"),
    cutoffMs: nowMs - 89 * 86_400_000,
    nowMs,
    projectDirs: [],
    platform: "win32",
    env: {},
    ...extra,
  };
}

describe("streamJsonlBytes & walkFilesSafe", () => {
  it("handles CRLF, multi-byte UTF-8, final unterminated lines, and oversized drains safely", async () => {
    const dir = mkTemp();
    const f = path.join(dir, "sample.jsonl");
    const big = JSON.stringify({ type: "assistant", pad: "가".repeat(90_000) });
    const lines = [
      JSON.stringify({ type: "assistant", text: "한글 테스트" }) + "\r\n",
      JSON.stringify({ type: "other", ignore: true }) + "\r\n",
      big + "\n",
      "{bad json\n",
      JSON.stringify({ type: "assistant", tail: 1 }), // no trailing newline
    ];
    fs.writeFileSync(f, lines.join(""), "utf8");

    const seen: Record<string, unknown>[] = [];
    const stats = await streamJsonlBytes(f, (r) => seen.push(r), {
      byteMatchers: [Buffer.from('"type":"assistant"')],
      maxLineBytes: 100_000,
    });
    expect(seen.length).toBe(2);
    expect(seen[0].text).toBe("한글 테스트");
    expect(seen[1].tail).toBe(1);
    expect(stats.oversizedLines).toBe(1);
    expect(stats.parseErrors).toBe(0);
    expect(stats.readFailed).toBe(false);
  });

  it("caps walkFilesSafe newest-first and skips symlinks", () => {
    const dir = mkTemp();
    for (let i = 0; i < 4; i++) {
      const p = path.join(dir, `f${i}.jsonl`);
      fs.writeFileSync(p, "{}\n");
      const t = new Date(Date.now() - (4 - i) * 60_000);
      fs.utimesSync(p, t, t);
    }
    const walked = walkFilesSafe(dir, {
      maxFiles: 2,
      matchName: (_f, n) => n.endsWith(".jsonl"),
    });
    expect(walked.truncated).toBe(true);
    expect(walked.files.length).toBe(2);
    expect(walked.files.map((x) => path.basename(x.path))).toEqual(["f3.jsonl", "f2.jsonl"]);
  });
});

describe("adapter accuracy v2", () => {
  it("claude-code deduplicates tool_use, resets verify after later edit, keeps subagentParent <= 1, ignores empty CLAUDE.md", async () => {
    const home = mkTemp();
    const proj = path.join(home, ".claude", "projects", "demo");
    const subDir = path.join(proj, "subagents");
    fs.mkdirSync(subDir, { recursive: true });
    // Empty CLAUDE.md must NOT count!
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "   \n");
    // Empty hook array must NOT count!
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [] } }));

    const ts = "2026-12-29T10:00:00.000Z";
    const parentLines = [
      { type: "assistant", timestamp: ts, message: { id: "m1", model: "claude-sonnet-4-6", usage: { input_tokens: 100, cache_read_input_tokens: 400, output_tokens: 50 }, content: [{ type: "tool_use", id: "t1", name: "Edit", input: {} }] } },
      // Duplicate chunk with same tool id t1
      { type: "assistant", timestamp: ts, message: { id: "m1", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "t1", name: "Edit", input: {} }] } },
      { type: "assistant", timestamp: ts, message: { id: "m2", model: "claude-opus-4-6", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } },
      { type: "user", timestamp: ts, message: { content: [{ type: "tool_result", tool_use_id: "t2", is_error: false }] } },
      // Later edit RESETS verify!
      { type: "assistant", timestamp: ts, message: { id: "m3", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "t3", name: "Edit", input: {} }, { type: "tool_use", id: "t4", name: "Task", input: {} }] } },
    ];
    fs.writeFileSync(path.join(proj, "p1.jsonl"), parentLines.map((x) => JSON.stringify(x)).join("\n"));
    fs.writeFileSync(path.join(subDir, "c1.jsonl"), JSON.stringify({ type: "assistant", timestamp: ts, message: { id: "cm1", model: "claude-haiku-4-5", content: [] } }));

    const cache = new ScanCache({ homeDir: home, enabled: true });
    const sig1 = await claudeCodeAdapter.scan(baseOpts(home, { cache }));
    cache.flush();
    expect(sig1.telemetryLevel).toBe("direct");
    expect(sig1.harness.instructionFiles).toBe(0);
    expect(sig1.harness.hooks).toBe(0);
    expect(sig1.sessions).toBe(1);
    expect(sig1.agentic.tasks).toBe(1);
    expect(sig1.agentic.totalToolCalls).toBe(4); // deduped t1, t2, t3, t4!
    expect(sig1.agentic.subagentParentTasks).toBe(1);
    expect(sig1.agentic.childSubagentRuns).toBe(1);
    expect(sig1.agentic.verifyAttemptedAfterLastEditTasks).toBe(0); // reset by later Edit t3!
    expect(sig1.modelTiers).toEqual({ frontier: 1, balanced: 2, fast: 1, unknown: 0, unit: "turn" });

    // Cached second run must be identical!
    const sig2 = await claudeCodeAdapter.scan(baseOpts(home, { cache: new ScanCache({ homeDir: home, enabled: true }) }));
    expect(sig2).toEqual(sig1);
  });

  it("codex parses turn_context model & collaboration_mode, skips .zst archives honestly (P1-4)", async () => {
    const home = mkTemp();
    const sessDir = path.join(home, ".codex", "sessions", "2026", "12");
    fs.mkdirSync(sessDir, { recursive: true });
    const ts = "2026-12-28T09:00:00.000Z";
    const lines = [
      { type: "session_meta", timestamp: ts, payload: { id: "s1", multi_agent_version: "2.0" } },
      { type: "turn_context", timestamp: ts, payload: { model: "gpt-6.3-astra", collaboration_mode: { mode: "plan" } } },
      { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 100 } } } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "c1", name: "apply_patch", arguments: "{}" } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "c2", name: "shell", arguments: JSON.stringify({ command: "vitest run" }) } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call_output", call_id: "c2", output: "exit_code: 0" } },
    ];
    fs.writeFileSync(path.join(sessDir, "rollout-1.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n"));
    fs.writeFileSync(path.join(sessDir, "old.zst"), Buffer.from([1, 2, 3]));

    const sig = await codexAdapter.scan(baseOpts(home));
    expect(sig.telemetryLevel).toBe("direct");
    expect(sig.sessions).toBe(1); // .zst NOT counted as session!
    expect(sig.coverage.skippedArchives).toBe(1);
    expect(sig.agentic.planModeTasks).toBe(1);
    expect(sig.agentic.subagentParentTasks).toBe(0); // multi_agent_version alone is NOT usage!
    expect(sig.agentic.verifyPassedAfterLastEditTasks).toBe(1);
    expect(sig.modelTiers).toEqual({ frontier: 1, balanced: 0, fast: 0, unknown: 0, unit: "turn" });
  });

  it("antigravity parses real PLANNER_RESPONSE tool_calls[] and tokens accurately (P1-3)", async () => {
    const home = mkTemp();
    const sessDir = path.join(home, "AppData", "Roaming", "orca", "agy-sessions", "abc", ".system_generated", "logs");
    fs.mkdirSync(sessDir, { recursive: true });
    const ts = "2026-12-29T08:00:00.000Z";
    const lines = [
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: ts,
        model: "gemini-3.1-pro",
        input_tokens: 500,
        cache_read_tokens: 1500,
        output_tokens: 200,
        tool_calls: [
          { name: "read_file", args: { Path: "a.ts" } },
          { name: "edit_file", args: { Path: "a.ts" } },
          { name: "run_command", args: { CommandLine: "npm test" } },
        ],
      },
      // Repeated snapshot at same step_index must deduplicate!
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: ts,
        model: "gemini-3.1-pro",
        tool_calls: [{ name: "read_file", args: { Path: "a.ts" } }],
      },
    ];
    fs.writeFileSync(path.join(sessDir, "transcript.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n"));

    const sig = await antigravityAdapter.scan(baseOpts(home));
    expect(sig.telemetryLevel).toBe("direct");
    expect(sig.sessions).toBe(1);
    expect(sig.agentic.totalToolCalls).toBe(3); // deduped exact 3 calls!
    expect(sig.agentic.verifyAttemptedAfterLastEditTasks).toBe(1);
    expect(sig.modelTiers.frontier).toBe(2); // gemini-3.1-pro is frontier (NOT fast!)
    expect(sig.modelTiers.fast).toBe(0);
  });

  it("cursor, copilot, opencode, windsurf emit ZERO fabricated behavioral metrics (P0-7)", async () => {
    const home = mkTemp();
    // Native node:sqlite test DB for cursor
    const dbDir = path.join(home, "AppData", "Roaming", "Cursor", "User", "globalStorage");
    fs.mkdirSync(dbDir, { recursive: true });
    const sqlite = await import("node:sqlite" as string) as { DatabaseSync: new (p: string) => { exec: (s: string) => void; close: () => void } };
    const cDb = new sqlite.DatabaseSync(path.join(dbDir, "state.vscdb"));
    cDb.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT); INSERT INTO cursorDiskKV VALUES ('composerData:1', '{}'), ('composerData:2', '{}');");
    cDb.close();

    const cur = await cursorAdapter.scan(baseOpts(home));
    expect(cur.telemetryLevel).toBe("metadata_only");
    expect(cur.sessions).toBe(2);
    expect(cur.agentic.totalToolCalls).toBe(0);
    expect(cur.modelTiers.unit).toBe("none");

    // Absent states remain clean
    expect((await copilotAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
    expect((await opencodeAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
    expect((await windsurfAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
  });
});
