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
import { openReadOnlySqlite, reclaimStaleTempDirs } from "../src/sqlite.js";

const tempDirs: string[] = [];

function mkTemp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-v21-test-"));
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

describe("streamJsonlBytes, walkFilesSafe, ScanCache & SQLite safety", () => {
  it("handles CRLF, multi-byte UTF-8, final unterminated lines, spaced JSON, and oversized drains", async () => {
    const dir = mkTemp();
    const f = path.join(dir, "sample.jsonl");
    const big = JSON.stringify({ type: "assistant", pad: "가".repeat(90_000) });
    const lines = [
      '{"type" : "assistant", "text": "한글 테스트"}\r\n',
      JSON.stringify({ type: "other", ignore: true }) + "\r\n",
      big + "\n",
      "{bad json\n",
      JSON.stringify({ type: "assistant", tail: 1 }),
    ];
    fs.writeFileSync(f, lines.join(""), "utf8");

    const seen: Record<string, unknown>[] = [];
    const stats = await streamJsonlBytes(f, (r) => seen.push(r), {
      byteMatchers: [Buffer.from("assistant")],
      maxLineBytes: 100_000,
    });
    expect(seen.length).toBe(2);
    expect(seen[0].text).toBe("한글 테스트");
    expect(seen[1].tail).toBe(1);
    expect(stats.oversizedLines).toBe(1);
    expect(stats.readFailed).toBe(false);
  });

  it("caps walkFilesSafe newest-first and flags truncation on depth overflow", () => {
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
    expect(walked.files.map((x) => path.basename(x.path))).toEqual(["f3.jsonl", "f2.jsonl"]);

    const nested = path.join(dir, "a", "b");
    fs.mkdirSync(nested, { recursive: true });
    const dWalk = walkFilesSafe(dir, { maxDepth: 1, matchName: () => true });
    expect(dWalk.truncated).toBe(true);
  });

  it("ScanCache enforces exact windowKey, exact mtimeMs, and refuses to cache readFailed entries (P1-1)", () => {
    const home = mkTemp();
    const cache = new ScanCache({ homeDir: home, enabled: true });
    const f = path.join(home, "x.jsonl");
    cache.set("claude-code", 3, f, { size: 10, mtimeMs: 1000.5 }, { readFailed: true, activeDates: [] }, "w1");
    expect(cache.get("claude-code", 3, f, { size: 10, mtimeMs: 1000.5 }, "w1")).toBeNull();

    cache.set("claude-code", 3, f, { size: 10, mtimeMs: 1000.5 }, { ok: true, activeDates: ["2026-12-29"] }, "w1");
    expect(cache.get("claude-code", 3, f, { size: 10, mtimeMs: 1001.5 }, "w1")).toBeNull(); // +1ms must MISS!
    expect(cache.get("claude-code", 3, f, { size: 10, mtimeMs: 1000.5 }, "w2")).toBeNull(); // different window must MISS!
    expect(cache.get("claude-code", 3, f, { size: 10, mtimeMs: 1000.5 }, "w1")).toEqual({
      ok: true,
      activeDates: ["2026-12-29"],
    });
  });

  it("reclaimStaleTempDirs NEVER deletes unrelated os.tmpdir()/aifolio-db-* directories (P1-11)", async () => {
    const home = mkTemp();
    const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-db-unrelated-"));
    tempDirs.push(unrelated);
    const oldTime = new Date(Date.now() - 2 * 3_600_000);
    fs.writeFileSync(path.join(unrelated, "keep.txt"), "important");
    fs.utimesSync(unrelated, oldTime, oldTime);

    reclaimStaleTempDirs(home);
    expect(fs.existsSync(path.join(unrelated, "keep.txt"))).toBe(true);

    // Calling openReadOnlySqlite on absent file also leaves unrelated dir intact!
    const res = await openReadOnlySqlite(path.join(home, "missing.db"), { homeDir: home });
    expect(res.status).toBe("absent");
    expect(fs.existsSync(path.join(unrelated, "keep.txt"))).toBe(true);
  });
});

describe("adapter accuracy v2.1", () => {
  it("claude-code filters strictly by event time, handles spaced JSON, excludes child toolCalls, and requires is_error===false (P1-1, P1-7, P1-8)", async () => {
    const home = mkTemp();
    const proj = path.join(home, ".claude", "projects", "demo");
    const subDir = path.join(proj, "subagents");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "   \n");
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{}] } }));

    const oldTs = "2025-01-01T10:00:00.000Z";
    const ts = "2026-12-29T10:00:00.000Z";
    const parentLines = [
      // Out-of-window call MUST NOT be counted!
      JSON.stringify({ type: "assistant", timestamp: oldTs, message: { id: "old", model: "claude-opus-4-6", content: [{ type: "tool_use", id: "tOld", name: "Edit", input: {} }] } }),
      // Undated call MUST NOT be counted (only increments undatedRecords)!
      JSON.stringify({ type: "assistant", message: { id: "undated", model: "claude-opus-4-6", content: [{ type: "tool_use", id: "tUnd", name: "Edit", input: {} }] } }),
      // Valid spaced JSON inside window!
      `{"type" : "assistant", "timestamp": "${ts}", "message": {"id": "m1", "model": "claude-sonnet-4-6", "content": [{"type": "tool_use", "id": "t1", "name": "Edit", "input": {}}]}}`,
      // Duplicate chunk with same tool id t1
      JSON.stringify({ type: "assistant", timestamp: ts, message: { id: "m1", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "t1", name: "Edit", input: {} }] } }),
      // Check command with MISSING is_error flag MUST stay unknown (not passed)!
      JSON.stringify({ type: "assistant", timestamp: ts, message: { id: "m2", model: "claude-opus-4-6", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } }),
      JSON.stringify({ type: "user", timestamp: ts, message: { content: [{ type: "tool_result", tool_use_id: "t2" }] } }),
      // Historical hookEvent attachment MUST NOT inflate configured hooks!
      JSON.stringify({ type: "attachment", timestamp: ts, attachment: { hookEvent: "PostToolUse" } }),
    ];
    fs.writeFileSync(path.join(proj, "p1.jsonl"), parentLines.join("\n"));
    fs.writeFileSync(
      path.join(subDir, "c1.jsonl"),
      JSON.stringify({
        type: "assistant",
        timestamp: ts,
        message: { id: "cm1", model: "claude-haiku-4-5", content: [{ type: "tool_use", id: "childCall", name: "Read", input: {} }] },
      })
    );

    const cache = new ScanCache({ homeDir: home, enabled: true });
    const sig1 = await claudeCodeAdapter.scan(baseOpts(home, { cache }));
    cache.flush();
    expect(sig1.telemetryLevel).toBe("direct");
    expect(sig1.harness.instructionFiles).toBe(0);
    expect(sig1.harness.hooks).toBe(0);
    expect(sig1.coverage.undatedRecords).toBe(1);
    expect(sig1.agentic.totalToolCalls).toBe(2); // ONLY t1 and t2! (excluded old, undated, dup, childCall)
    expect(sig1.agentic.childSubagentRuns).toBe(1);
    expect(sig1.agentic.verifyAttemptedAfterLastEditTasks).toBe(1);
    expect(sig1.agentic.verifyPassedAfterLastEditTasks).toBe(0);
    expect(sig1.agentic.verifyUnknownOutcomeTasks).toBe(1);
    expect(sig1.modelTiers).toEqual({ frontier: 1, balanced: 1, fast: 0, unknown: 0, unit: "turn" });

    const sig2 = await claudeCodeAdapter.scan(baseOpts(home, { cache: new ScanCache({ homeDir: home, enabled: true }) }));
    expect(sig2).toEqual(sig1);
  });

  it("codex ignores write_stdin as edit, parses Process exited with code 0, and keeps session_meta out of turn tiers (P1-4, P1-7)", async () => {
    const home = mkTemp();
    const sessDir = path.join(home, ".codex", "sessions", "2026", "12");
    fs.mkdirSync(sessDir, { recursive: true });
    const ts = "2026-12-28T09:00:00.000Z";
    const lines = [
      { type: "session_meta", timestamp: ts, payload: { id: "s1", model: "gpt-6.3-astra" } },
      { type: "turn_context", timestamp: ts, payload: { model: "gpt-6.3-astra", collaboration_mode: { mode: "plan" } } },
      { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 100 } } } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "c1", name: "apply_patch", arguments: "{}" } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "c2", name: "shell", arguments: JSON.stringify({ command: "vitest run" }) } },
      { type: "response_item", timestamp: ts, payload: { type: "function_call_output", call_id: "c2", output: "Process exited with code 0" } },
      // write_stdin MUST NOT reset verify or count as edit!
      { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "c3", name: "write_stdin", arguments: "{}" } },
    ];
    fs.writeFileSync(path.join(sessDir, "rollout-1.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n"));
    fs.writeFileSync(path.join(sessDir, "old.zst"), Buffer.from([1, 2, 3]));

    const sig = await codexAdapter.scan(baseOpts(home));
    expect(sig.sessions).toBe(1);
    expect(sig.coverage.skippedArchives).toBe(1);
    expect(sig.agentic.verifyPassedAfterLastEditTasks).toBe(1);
    expect(sig.modelTiers).toEqual({ frontier: 1, balanced: 0, fast: 0, unknown: 0, unit: "turn" }); // NOT 2!
  });

  it("antigravity counts two ID-less PLANNER_RESPONSE records separately and filters event dates (P1-3, P1-8)", async () => {
    const home = mkTemp();
    const sessDir = path.join(home, "AppData", "Roaming", "orca", "agy-sessions", "abc", ".system_generated", "logs");
    fs.mkdirSync(sessDir, { recursive: true });
    const ts = "2026-12-29T08:00:00.000Z";
    const lines = [
      { type: "PLANNER_RESPONSE", created_at: ts, model: "gemini-3.1-pro", tool_calls: [{ name: "read_file", args: {} }] },
      { type: "PLANNER_RESPONSE", created_at: ts, model: "gemini-3.1-pro", tool_calls: [{ name: "read_file", args: {} }] },
      { type: "PLANNER_RESPONSE", created_at: "2025-01-01T00:00:00.000Z", model: "gemini-3.1-pro", tool_calls: [{ name: "read_file", args: {} }] },
    ];
    fs.writeFileSync(path.join(sessDir, "transcript.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n"));

    const sig = await antigravityAdapter.scan(baseOpts(home));
    expect(sig.sessions).toBe(1);
    expect(sig.agentic.totalToolCalls).toBe(2); // two distinct lines counted; out-of-window excluded!
    expect(sig.modelTiers.frontier).toBe(2);
  });

  it("cursor, copilot, opencode, windsurf emit ZERO fabricated behavioral metrics (P0-7)", async () => {
    const home = mkTemp();
    const dbDir = path.join(home, "AppData", "Roaming", "Cursor", "User", "globalStorage");
    fs.mkdirSync(dbDir, { recursive: true });
    const sqlite = (await import("node:sqlite" as string)) as {
      DatabaseSync: new (p: string) => { exec: (s: string) => void; close: () => void };
    };
    const cDb = new sqlite.DatabaseSync(path.join(dbDir, "state.vscdb"));
    cDb.exec(
      "CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT); INSERT INTO cursorDiskKV VALUES ('composerData:1', '{}'), ('composerData:2', '{}');"
    );
    cDb.close();

    const cur = await cursorAdapter.scan(baseOpts(home));
    expect(cur.telemetryLevel).toBe("metadata_only");
    expect(cur.sessions).toBe(2);
    expect(cur.agentic.totalToolCalls).toBe(0);
    expect(cur.modelTiers.unit).toBe("none");

    expect((await copilotAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
    expect((await opencodeAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
    expect((await windsurfAdapter.scan(baseOpts(home))).telemetryLevel).toBe("absent");
  });
});
