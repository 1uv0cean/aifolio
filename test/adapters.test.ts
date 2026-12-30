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
import {
  classifyTimestamp,
  fingerprintFileHeadTail,
  hasAsciiUnicodeEscape,
  streamJsonlBytes,
  walkFilesSafe,
  walkFilesSafeAsync,
  type AdapterScanOptions,
} from "../src/adapters/types.js";
import { windsurfAdapter } from "../src/adapters/windsurf.js";
import { clearScanCache, getScanCachePath, ScanCache } from "../src/scan-cache.js";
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

  it("ScanCache v4 enforces exact windowKey, exact mtimeMs, content fp, future invalidation, and refuses readFailed (P1-1)", async () => {
    const home = mkTemp();
    const cache = new ScanCache({ homeDir: home, enabled: true });
    expect(cache.isEnabled()).toBe(true);
    expect(new ScanCache({ homeDir: home, enabled: false }).isEnabled()).toBe(false);
    const f = path.join(home, "x.jsonl");
    cache.set("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, { readFailed: true, activeDates: [] }, "w1");
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1")).toBeNull();

    cache.set("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, { ok: true, activeDates: ["2026-12-29"] }, "w1", 2000, 1400);
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1001.5, fp: "abc" }, "w1", 1500)).toBeNull(); // +1ms must MISS!
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "def" }, "w1", 1500)).toBeNull(); // changed fp must MISS!
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w2", 1500)).toBeNull(); // different window must MISS!
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1", 1500)).toEqual({
      ok: true,
      activeDates: ["2026-12-29"],
    });
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1", 2000)).toBeNull(); // future event now eligible -> MISS & evict!
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1", 1500)).toBeNull(); // evicted above!

    // Reverse clock move: latestIncludedTsMs > nowMs MUST miss & evict!
    cache.set("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, { ok: true, activeDates: ["2026-12-30"] }, "w1", null, 1800);
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1", 1500)).toBeNull();
    expect(cache.get("claude-code", 5, f, { size: 10, mtimeMs: 1000.5, fp: "abc" }, "w1", 1900)).toBeNull();

    // Equal-size preserved-mtime replacement fingerprint MUST change (small, 10 KiB middle, 20 KiB middle)!
    fs.writeFileSync(f, JSON.stringify({ type: "assistant", name: "Edit" }) + "\n");
    const st1 = fs.statSync(f);
    const fp1 = await fingerprintFileHeadTail(f, st1.size);
    fs.writeFileSync(f, JSON.stringify({ type: "assistant", name: "Read" }) + "\n");
    fs.utimesSync(f, st1.atime, st1.mtime);
    const st2 = fs.statSync(f);
    const fp2 = await fingerprintFileHeadTail(f, st2.size);
    expect(st2.size).toBe(st1.size);
    expect(fp2).not.toBe(fp1);

    for (const totalSize of [10_240, 20_480]) {
      const mf = path.join(home, `mid-${totalSize}.jsonl`);
      const bufA = Buffer.alloc(totalSize, 0x61);
      const bufB = Buffer.alloc(totalSize, 0x61);
      bufB[Math.floor(totalSize / 2)] = 0x62;
      fs.writeFileSync(mf, bufA);
      const mst1 = fs.statSync(mf);
      const mfp1 = await fingerprintFileHeadTail(mf, mst1.size);
      fs.writeFileSync(mf, bufB);
      fs.utimesSync(mf, mst1.atime, mst1.mtime);
      const mst2 = fs.statSync(mf);
      const mfp2 = await fingerprintFileHeadTail(mf, mst2.size);
      expect(mst2.size).toBe(mst1.size);
      expect(mfp2).not.toBe(mfp1);
    }
  });

  it("walkFilesSafeAsync overlaps dir reads, bounds stat concurrency, and preserves prefix when capped (P1-2)", async () => {
    const dir = mkTemp();
    for (let i = 0; i < 6; i++) {
      const sub = path.join(dir, `d${i}`);
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, "a.jsonl"), "{}\n");
    }
    const rParallel = await walkFilesSafeAsync(dir, {
      maxFiles: 20,
      matchName: (_f, n) => n.endsWith(".jsonl"),
    });
    expect(rParallel.files.length).toBe(6);
    expect(rParallel.truncated).toBe(false);

    const flat = mkTemp();
    for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(flat, `f${i}.jsonl`), "{}\n");
    const rCap = await walkFilesSafeAsync(flat, {
      maxVisitedEntries: 3,
      matchName: (_f, n) => n.endsWith(".jsonl"),
    });
    expect(rCap.truncated).toBe(true);
    expect(rCap.files.length).toBe(3); // retained prefix instead of dropping all 3!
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

  it("R4 regressions: Claude Unicode escapes & future cache invalidation, Codex reset & TOML MCP, Gemini strict msg ts, Antigravity MCP", async () => {
    // 1) Claude Unicode-escaped type/value + same-day future event invalidation
    const h1 = mkTemp();
    const p1 = path.join(h1, ".claude", "projects", "esc");
    fs.mkdirSync(p1, { recursive: true });
    const f1 = path.join(p1, "s.jsonl");
    fs.writeFileSync(
      f1,
      [
        `{"t\\u0079pe":"ass\\u0069stant","timestamp":"2026-12-30T11:00:00.000Z","message":{"id":"e1","model":"claude-sonnet-4-6","content":[{"type":"tool_use","id":"et1","name":"Edit","input":{}},{"type":"tool_use","id":"et2","name":"Bash","input":{"command":"npm test"}}]}}`,
        `{"type":"user","timestamp":"2026-12-30T11:01:00.000Z","message":{"content":[{"type":"tool_result","tool_use_id":"et\\u0032","is_error":false}]}}`,
        `{"type":"assistant","timestamp":"2026-12-30T13:00:00.000Z","message":{"id":"e2","model":"claude-sonnet-4-6","content":[{"type":"tool_use","id":"et3","name":"Read","input":{}}]}}`,
      ].join("\n")
    );
    const cache1 = new ScanCache({ homeDir: h1, enabled: true });
    const noon = Date.UTC(2026, 11, 30, 12, 0, 0);
    const twoPm = Date.UTC(2026, 11, 30, 14, 0, 0);
    const sNoon = await claudeCodeAdapter.scan(baseOpts(h1, { nowMs: noon, cache: cache1 }));
    cache1.flush();
    expect(sNoon.agentic.totalToolCalls).toBe(2);
    expect(sNoon.agentic.verifyPassedAfterLastEditTasks).toBe(1);
    const sTwoPm = await claudeCodeAdapter.scan(
      baseOpts(h1, { nowMs: twoPm, cache: new ScanCache({ homeDir: h1, enabled: true }) })
    );
    expect(sTwoPm.agentic.totalToolCalls).toBe(3);

    // 2) Codex pre-window cumulative reset (100 -> 0 -> 140 yields delta 140), non-edit does NOT emit patch, TOML MCP skips disabled/empty
    const h2 = mkTemp();
    const cs = path.join(h2, ".codex", "sessions", "2026", "12");
    fs.mkdirSync(cs, { recursive: true });
    fs.writeFileSync(
      path.join(h2, ".codex", "config.toml"),
      [
        "[mcp_servers.empty_srv]",
        "[mcp_servers.off_srv]",
        'command = "node"',
        "enabled = false",
        "[mcp_servers.real_srv]",
        'command = "npx"',
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(cs, "r.jsonl"),
      [
        JSON.stringify({ type: "event_msg", timestamp: "2026-09-01T00:00:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 } } } }),
        JSON.stringify({ type: "event_msg", timestamp: "2026-09-02T00:00:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } } } }),
        JSON.stringify({ type: "event_msg", timestamp: "2026-12-29T00:00:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 140, cached_input_tokens: 0, output_tokens: 10 } } } }),
        JSON.stringify({ type: "response_item", timestamp: "2026-12-29T00:00:00.000Z", payload: { type: "function_call", call_id: "g1", name: "read_file", arguments: "{}" } }),
      ].join("\n")
    );
    const cod = await codexAdapter.scan(baseOpts(h2));
    expect(cod.tokenUsage.inputTokens).toBe(140);
    expect(cod.harness.mcpRegistrations).toBe(1);
    expect(cod.modes).not.toContain("patch");

    // 3) Gemini JSON message with missing/future timestamp MUST NOT fall back to file startTime
    const h3 = mkTemp();
    const gDir = path.join(h3, ".gemini", "tmp", "proj", "chats");
    fs.mkdirSync(gDir, { recursive: true });
    fs.writeFileSync(
      path.join(gDir, "chat1.json"),
      JSON.stringify({
        startTime: "2026-12-29T10:00:00.000Z",
        messages: [
          { model: "gemini-2.5-pro", toolCalls: [{ name: "a" }] },
          { timestamp: "2026-12-30T23:59:00.000Z", model: "gemini-2.5-pro", toolCalls: [{ name: "b" }] },
        ],
      })
    );
    const gem = await geminiCliAdapter.scan(baseOpts(h3));
    expect(gem.sessions).toBe(0);
    expect(gem.agentic.totalToolCalls).toBe(0);
    expect(gem.coverage.undatedRecords).toBe(1);

    // 4) Antigravity mcp_config skips disabled/empty servers
    const h4 = mkTemp();
    const aDir = path.join(h4, ".gemini", "antigravity");
    fs.mkdirSync(aDir, { recursive: true });
    fs.writeFileSync(
      path.join(aDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          empty: {},
          off: { command: "node", disabled: true },
          live: { url: "https://mcp.example.com" },
        },
      })
    );
    const agy = await antigravityAdapter.scan(baseOpts(h4));
    expect(agy.harness.mcpRegistrations).toBe(1);
  });

  it("R5 regressions: strict calendar/offset ts, byteMatchers \\u fallback, queued-dir truncation, reverse-clock Claude, disabled MCP, Codex mixed tokens & contradictory exits", async () => {
    const nowMs = Date.UTC(2026, 11, 30, 14, 0, 0);
    // 1) classifyTimestamp rejects impossible date & offset-less string, accepts explicit offset
    expect(classifyTimestamp("2026-02-30T10:00:00.000Z", nowMs).kind).toBe("invalid");
    expect(classifyTimestamp("2026-12-29T10:00:00", nowMs).kind).toBe("invalid");
    expect(classifyTimestamp("2026-12-29T19:00:00+09:00", nowMs).kind).toBe("ok");

    // 2) streamJsonlBytes bypasses byteMatchers for lines containing \u escapes
    const dEsc = mkTemp();
    const escFile = path.join(dEsc, "esc.jsonl");
    fs.writeFileSync(escFile, `{"type":"turn_\\u0063ontext","val":42}\n{"type":"other"}\n`);
    const matched: Record<string, unknown>[] = [];
    await streamJsonlBytes(escFile, (r) => matched.push(r), { byteMatchers: [Buffer.from("turn_context")] });
    expect(matched.length).toBe(1);
    expect(matched[0].val).toBe(42);

    // 3) walkFilesSafeAsync marks truncated=true when maxVisitedEntries leaves queued child dir
    const dWalk = mkTemp();
    const child = path.join(dWalk, "sub");
    fs.mkdirSync(child, { recursive: true });
    fs.writeFileSync(path.join(child, "a.jsonl"), "{}\n");
    const wr = await walkFilesSafeAsync(dWalk, { maxVisitedEntries: 1, matchName: () => true });
    expect(wr.truncated).toBe(true);

    // 4) Claude disabled/enabled=false MCP skipped + reverse-clock cache miss (14:00 -> noon)
    const hCl = mkTemp();
    fs.mkdirSync(path.join(hCl, ".claude", "projects", "rev"), { recursive: true });
    fs.writeFileSync(
      path.join(hCl, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          off1: { command: "node", disabled: true },
          off2: { url: "https://x.example", enabled: false },
          live: { command: "npx" },
        },
      })
    );
    fs.writeFileSync(
      path.join(hCl, ".claude", "projects", "rev", "s.jsonl"),
      [
        JSON.stringify({ type: "assistant", timestamp: "2026-12-30T11:00:00.000Z", message: { id: "r1", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "rt1", name: "Read", input: {} }] } }),
        JSON.stringify({ type: "assistant", timestamp: "2026-12-30T13:00:00.000Z", message: { id: "r2", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "rt2", name: "Read", input: {} }] } }),
      ].join("\n")
    );
    const cacheRev = new ScanCache({ homeDir: hCl, enabled: true });
    const twoPm = Date.UTC(2026, 11, 30, 14, 0, 0);
    const noon = Date.UTC(2026, 11, 30, 12, 0, 0);
    const s2pm = await claudeCodeAdapter.scan(baseOpts(hCl, { nowMs: twoPm, cache: cacheRev }));
    cacheRev.flush();
    expect(s2pm.harness.mcpRegistrations).toBe(1);
    expect(s2pm.agentic.totalToolCalls).toBe(2);
    const sNoon = await claudeCodeAdapter.scan(
      baseOpts(hCl, { nowMs: noon, cache: new ScanCache({ homeDir: hCl, enabled: true }) })
    );
    expect(sNoon.agentic.totalToolCalls).toBe(1);

    // 5) Codex whitespace TOML endpoint skipped, mixed total/last ignores last_token_usage, contradictory exit lines stay unknown
    const hCx = mkTemp();
    const cxDir = path.join(hCx, ".codex", "sessions", "2026", "12");
    fs.mkdirSync(cxDir, { recursive: true });
    fs.writeFileSync(
      path.join(hCx, ".codex", "config.toml"),
      ['[mcp_servers.ws]', 'command = "   "', '[mcp_servers.ok]', 'url = "https://mcp.example"'].join("\n")
    );
    const ts = "2026-12-29T09:00:00.000Z";
    const mkCodexExit = (fileName: string, out: string) => {
      const lines = [
        { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 } } } },
        { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } } } },
        { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 120, cached_input_tokens: 0, output_tokens: 0 } } } },
        { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "e1", name: "apply_patch", arguments: "{}" } },
        { type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "t1", name: "shell", arguments: JSON.stringify({ command: "npm test" }) } },
        { type: "response_item", timestamp: ts, payload: { type: "function_call_output", call_id: "t1", output: out } },
      ];
      fs.writeFileSync(path.join(cxDir, fileName), lines.map((x) => JSON.stringify(x)).join("\n"));
    };
    mkCodexExit("r1.jsonl", "Process exited with code 0\nProcess exited with code 1");
    mkCodexExit("r2.jsonl", "Process exited with code 1\nProcess exited with code 0");
    const cx = await codexAdapter.scan(baseOpts(hCx));
    expect(cx.harness.mcpRegistrations).toBe(1);
    expect(cx.tokenUsage.inputTokens).toBe(240); // 120 per file, NOT 130!
    expect(cx.agentic.verifyPassedAfterLastEditTasks).toBe(0);
    expect(cx.agentic.verifyUnknownOutcomeTasks).toBe(2);
  });

  it("R6 regressions: hasAsciiUnicodeEscape, ctimeMs invalidates off-center preserved-mtime rewrite, expired flush/clear v4+v5, Codex session_meta reverse-clock, mixed tokens, irreversible exit conflict", async () => {
    // 1) hasAsciiUnicodeEscape skips \u001b and \uac00, matches printable ASCII \u0079 and \u0032
    expect(hasAsciiUnicodeEscape(Buffer.from('{"text":"\\u001b[32mok\\uac00"}'))).toBe(false);
    expect(hasAsciiUnicodeEscape(Buffer.from('{"t\\u0079pe":"assistant"}'))).toBe(true);
    expect(hasAsciiUnicodeEscape(Buffer.from('{"tool_use_id":"et\\u0032"}'))).toBe(true);

    // 2) Off-center Edit->Read rewrite in 32,500-byte file with preserved mtime (ctimeMs catches rewrite!)
    const hOff = mkTemp();
    const pOff = path.join(hOff, ".claude", "projects", "offcenter");
    fs.mkdirSync(pOff, { recursive: true });
    const fOff = path.join(pOff, "s.jsonl");
    const tsOff = "2026-12-29T10:00:00.000Z";
    const mkOff = (toolName: "Edit" | "Read") => {
      const padA = JSON.stringify({ type: "other", pad: "a".repeat(6200) });
      const ev = JSON.stringify({
        type: "assistant",
        timestamp: tsOff,
        message: { id: "off1", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "ot1", name: toolName, input: {} }] },
      });
      const padB = JSON.stringify({ type: "other", pad: "b".repeat(26000) });
      return [padA, ev, padB].join("\n") + "\n";
    };
    const contentA = mkOff("Edit");
    const contentB = mkOff("Read");
    expect(contentA.length).toBe(contentB.length);
    fs.writeFileSync(fOff, contentA);
    const stA = fs.statSync(fOff);
    const cOff = new ScanCache({ homeDir: hOff, enabled: true });
    const sFirst = await claudeCodeAdapter.scan(baseOpts(hOff, { cache: cOff }));
    cOff.flush();
    expect(sFirst.agentic.editTasks).toBe(1);
    fs.writeFileSync(fOff, contentB);
    fs.utimesSync(fOff, stA.atime, stA.mtime);
    // Note: Windows updates ctimeMs on write even when mtime is restored (same as POSIX).
    const sAfter = await claudeCodeAdapter.scan(baseOpts(hOff, { cache: new ScanCache({ homeDir: hOff, enabled: true }) }));
    const sFresh = await claudeCodeAdapter.scan(baseOpts(hOff));
    expect(sFresh.agentic.editTasks).toBe(0);
    expect(sAfter.agentic.editTasks).toBe(0);

    // 3) Expired-only cache removes file on flush(), and clearScanCache removes both v4 and v5
    const hCache = mkTemp();
    const aifolioDir = path.join(hCache, ".aifolio");
    fs.mkdirSync(aifolioDir, { recursive: true });
    const v4Path = path.join(aifolioDir, "scan-cache-v4.json");
    const v5Path = getScanCachePath(hCache);
    fs.writeFileSync(v4Path, JSON.stringify({ version: 4, entries: {} }));
    fs.writeFileSync(
      v5Path,
      JSON.stringify({
        version: 5,
        entries: {
          old: { v: 5, w: "w", size: 1, mtimeMs: 1, ctimeMs: 1, fp: "x", earliestFutureTsMs: null, latestIncludedTsMs: null, expiresAt: 1, data: {} },
        },
      })
    );
    const expiredCache = new ScanCache({ homeDir: hCache, enabled: true });
    expiredCache.flush();
    expect(fs.existsSync(v5Path)).toBe(false);
    fs.writeFileSync(v5Path, JSON.stringify({ version: 5, entries: {} }));
    expect(clearScanCache(hCache)).toBe(true);
    expect(fs.existsSync(v4Path)).toBe(false);
    expect(fs.existsSync(v5Path)).toBe(false);

    // 4) Codex reverse-clock session_meta (edit at 11:00, meta at 13:00 -> scan at 14:00 then noon drops fallback tier!)
    const hMeta = mkTemp();
    const mDir = path.join(hMeta, ".codex", "sessions", "2026", "12");
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(
      path.join(mDir, "m.jsonl"),
      [
        JSON.stringify({ type: "session_meta", timestamp: "2026-12-30T13:00:00.000Z", payload: { id: "sm", model: "gpt-6.3-astra" } }),
        JSON.stringify({ type: "response_item", timestamp: "2026-12-30T11:00:00.000Z", payload: { type: "function_call", call_id: "mc1", name: "apply_patch", arguments: "{}" } }),
      ].join("\n")
    );
    const twoPm = Date.UTC(2026, 11, 30, 14, 0, 0);
    const noon = Date.UTC(2026, 11, 30, 12, 0, 0);
    const mc = new ScanCache({ homeDir: hMeta, enabled: true });
    const m2pm = await codexAdapter.scan(baseOpts(hMeta, { nowMs: twoPm, cache: mc }));
    mc.flush();
    expect(m2pm.modelTiers).toEqual({ frontier: 1, balanced: 0, fast: 0, unknown: 0, unit: "session" });
    const mNoon = await codexAdapter.scan(baseOpts(hMeta, { nowMs: noon, cache: new ScanCache({ homeDir: hMeta, enabled: true }) }));
    expect(mNoon.modelTiers).toEqual({ frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" });

    // 5) Codex mixed token transitions: (100 -> last 10 -> 120 = 120), (last 10 -> 120 = 120), (100 -> trailing last 10 = 110)
    const runTok = async (events: unknown[]) => {
      const h = mkTemp();
      const d = path.join(h, ".codex", "sessions", "2026", "12");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "t.jsonl"), events.map((x) => JSON.stringify(x)).join("\n"));
      return (await codexAdapter.scan(baseOpts(h))).tokenUsage.inputTokens;
    };
    const tkTs = "2026-12-29T09:00:00.000Z";
    const tot = (n: number) => ({ type: "event_msg", timestamp: tkTs, payload: { type: "token_count", info: { total_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: 0 } } } });
    const lst = (n: number) => ({ type: "event_msg", timestamp: tkTs, payload: { type: "token_count", info: { last_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: 0 } } } });
    expect(await runTok([tot(100), lst(10), tot(120)])).toBe(120);
    expect(await runTok([lst(10), tot(120)])).toBe(120);
    expect(await runTok([tot(100), lst(10)])).toBe(110);

    // 6) Codex exit-code positive, negative, both-order conflict, and irreversible 1->0->0 conflict
    const runExits = async (outputs: string[]) => {
      const h = mkTemp();
      const d = path.join(h, ".codex", "sessions", "2026", "12");
      fs.mkdirSync(d, { recursive: true });
      const lines = [
        { type: "response_item", timestamp: tkTs, payload: { type: "function_call", call_id: "e1", name: "apply_patch", arguments: "{}" } },
        { type: "response_item", timestamp: tkTs, payload: { type: "function_call", call_id: "v1", name: "shell", arguments: JSON.stringify({ command: "npm test" }) } },
        ...outputs.map((output) => ({ type: "response_item", timestamp: tkTs, payload: { type: "function_call_output", call_id: "v1", output } })),
      ];
      fs.writeFileSync(path.join(d, "e.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n"));
      const sig = await codexAdapter.scan(baseOpts(h));
      return {
        passed: sig.agentic.verifyPassedAfterLastEditTasks,
        unknown: sig.agentic.verifyUnknownOutcomeTasks,
      };
    };
    expect(await runExits(["Process exited with code 0"])).toEqual({ passed: 1, unknown: 0 });
    expect(await runExits(["Process exited with code 1"])).toEqual({ passed: 0, unknown: 0 });
    expect(await runExits(["Process exited with code 0\nProcess exited with code 1"])).toEqual({ passed: 0, unknown: 1 });
    expect(await runExits(["Process exited with code 1\nProcess exited with code 0"])).toEqual({ passed: 0, unknown: 1 });
    expect(await runExits(["Process exited with code 1", "Process exited with code 0", "Process exited with code 0"])).toEqual({ passed: 0, unknown: 1 });
  });

  it("R7 B1 regressions: structural Codex output filter preserves edits/context/tests containing output labels across spellings, key order, duplicates, malformed/future/undated rows, and 35-session score parity", async () => {
    const { buildSubmissionFromSignals } = await import("../src/scoring.js");
    const { reduceSubmissionV2 } = await import("../src/reducer.js");
    const { inspectSkippableCodexOutput } = await import("../src/adapters/codex.js");

    const nowMs = Date.UTC(2026, 11, 30, 14, 0, 0);
    const ts = "2026-12-29T10:00:00.000Z";
    const futureTs = "2026-12-30T16:00:00.000Z";

    // 1) Direct unit assertions on inspectSkippableCodexOutput
    const validOut = Buffer.from(
      JSON.stringify({ timestamp: ts, type: "response_item", payload: { call_id: "c1", output: "ok \\u0061", type: "function_call_output" } })
    );
    expect(inspectSkippableCodexOutput(validOut)?.skippable).toBe(true);
    const validCustomOut = Buffer.from(
      `  {  "payload" : { "type" : "custom_tool_call_output" , "output" : "done" , "call_id" : "c2" } , "type" : "response_item" , "timestamp" : "${ts}" }  `
    );
    expect(inspectSkippableCodexOutput(validCustomOut)?.skippable).toBe(true);
    // Duplicate overriding keys must bail to JSON.parse (or follow last-key semantics)!
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","type":"turn_context","timestamp":"${ts}","payload":{"type":"function_call_output"}}`))
    ).toBeNull();
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call_output","type":"function_call"}}`))
    ).toBeNull();
    // Escaped output label or non-output payload must NOT skip!
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call","name":"apply_patch","arguments":"function_call_output"}}`))
    ).toBeNull();
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call_\\u006futput"}}`))
    ).toBeNull();
    // Malformed JSON or missing timestamp must bail to JSON.parse!
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call_output","output":"broken`))
    ).toBeNull();
    expect(
      inspectSkippableCodexOutput(Buffer.from(`{"type":"response_item","payload":{"type":"function_call_output","call_id":"x"}}`))
    ).toBeNull();

    // 2) Literal vs Unicode-escaped output markers in apply_patch args, custom_tool_call, turn_context, and shell test args
    const runSingle = async (lines: string[]) => {
      const h = mkTemp();
      const d = path.join(h, ".codex", "sessions", "2026", "12");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "s.jsonl"), lines.join("\n") + "\n");
      return codexAdapter.scan(baseOpts(h, { nowMs }));
    };

    for (const marker of ["function_call_output", "custom_tool_call_output"]) {
      const litPatch = JSON.stringify({ type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "p1", name: "apply_patch", arguments: JSON.stringify({ patch: marker }) } });
      const escPatch = litPatch.replace(marker, marker.replace("o", "\\u006f"));
      const testCall = JSON.stringify({ type: "response_item", timestamp: ts, payload: { type: "function_call", call_id: "t1", name: "shell", arguments: JSON.stringify({ command: `npm test --grep ${marker}` }) } });
      const testOut = JSON.stringify({ type: "response_item", timestamp: ts, payload: { type: "function_call_output", call_id: "t1", output: "Process exited with code 0" } });
      const sLit = await runSingle([litPatch, testCall, testOut]);
      const sEsc = await runSingle([escPatch, testCall, testOut]);
      expect(sLit.agentic.totalToolCalls).toBe(2);
      expect(sLit.agentic.editTasks).toBe(1);
      expect(sLit.agentic.verifyPassedAfterLastEditTasks).toBe(1);
      expect(sLit.coverage.skippedUnreadable).toBe(0);
      expect(sEsc.agentic).toEqual(sLit.agentic);

      // turn_context with output label in instructions
      const tcLit = await runSingle([
        JSON.stringify({ type: "turn_context", timestamp: ts, payload: { model: "gpt-5.4", instructions: `handle ${marker}` } }),
      ]);
      expect(tcLit.sessions).toBe(1);
      expect(tcLit.modelTiers.frontier + tcLit.modelTiers.balanced + tcLit.modelTiers.fast + tcLit.modelTiers.unknown).toBe(1);
    }

    // 3) Duplicate keys overriding response_item -> turn_context and output -> function_call
    const dupRes = await runSingle([
      `{"type":"response_item","type":"turn_context","timestamp":"${ts}","payload":{"type":"function_call_output","model":"gpt-5.4"}}`,
      `{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call_output","type":"function_call","call_id":"dup1","name":"apply_patch","arguments":"{}"}}`,
    ]);
    expect(dupRes.sessions).toBe(1);
    expect(dupRes.agentic.editTasks).toBe(1);
    expect(dupRes.agentic.totalToolCalls).toBe(1);

    // 4) Malformed, future-dated, and undated output records still report parseErrors / earliestFutureTsMs / undatedRecords
    const edgeRes = await runSingle([
      `{"type":"response_item","timestamp":"${ts}","payload":{"type":"function_call_output","output":"unterminated`,
      JSON.stringify({ type: "response_item", timestamp: futureTs, payload: { type: "function_call_output", call_id: "fut", output: "ok" } }),
      JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "und", output: "ok" } }),
    ]);
    expect(edgeRes.coverage.skippedUnreadable).toBe(1);
    expect(edgeRes.coverage.undatedRecords).toBe(1);

    // 5) 35-session Codex corpus parity: neutral vs 1 patch with label vs 35 custom patches with label (cached & uncached)
    const run35 = async (label: string, patchAll: boolean) => {
      const h = mkTemp();
      const codexDir = path.join(h, ".codex");
      const d = path.join(codexDir, "sessions", "2026", "12");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(codexDir, "AGENTS.md"), "# agents\n");
      for (let i = 0; i < 35; i++) {
        const day = 23 + (i % 7);
        const dayTs = `2026-12-${String(day).padStart(2, "0")}T09:00:00.000Z`;
        const rows: unknown[] = [
          { type: "turn_context", timestamp: dayTs, payload: { model: "gpt-5.4" } },
          { type: "event_msg", timestamp: dayTs, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20 } } } },
        ];
        if (patchAll || i === 0) {
          rows.push(
            patchAll
              ? { type: "response_item", timestamp: dayTs, payload: { type: "custom_tool_call", call_id: `cp_${i}`, name: "apply_patch", input: `// ${label}` } }
              : { type: "response_item", timestamp: dayTs, payload: { type: "function_call", call_id: `fp_${i}`, name: "apply_patch", arguments: JSON.stringify({ patch: label }) } }
          );
        }
        rows.push(
          { type: "response_item", timestamp: dayTs, payload: { type: "function_call", call_id: `sh_${i}`, name: "shell", arguments: JSON.stringify({ command: "npm test" }) } },
          { type: "response_item", timestamp: dayTs, payload: { type: "function_call_output", call_id: `sh_${i}`, output: "Process exited with code 0" } }
        );
        fs.writeFileSync(path.join(d, `s_${i}.jsonl`), rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
      }
      const sigFresh = await codexAdapter.scan(baseOpts(h, { nowMs }));
      const cache = new ScanCache({ homeDir: h, enabled: true });
      await codexAdapter.scan(baseOpts(h, { nowMs, cache }));
      cache.flush();
      const sigCached = await codexAdapter.scan(baseOpts(h, { nowMs, cache: new ScanCache({ homeDir: h, enabled: true }) }));
      expect(sigCached).toEqual(sigFresh);
      const sub = buildSubmissionFromSignals([sigFresh], { window: "90d", now: new Date(nowMs) });
      const pay = reduceSubmissionV2(sub);
      return { sig: sigFresh, overall: pay.overallScore, agentic: pay.axes.agentic.score };
    };

    const oneNeutral = await run35("neutral_text", false);
    const oneFunc = await run35("function_call_output", false);
    const oneCustom = await run35("custom_tool_call_output", false);
    expect(oneFunc.sig.agentic).toEqual(oneNeutral.sig.agentic);
    expect(oneCustom.sig.agentic).toEqual(oneNeutral.sig.agentic);
    expect(oneFunc.overall).toBe(oneNeutral.overall);
    expect(oneCustom.overall).toBe(oneNeutral.overall);

    const allNeutral = await run35("neutral_text", true);
    const allFunc = await run35("function_call_output", true);
    const allCustom = await run35("custom_tool_call_output", true);
    expect(allFunc.sig.agentic.editTasks).toBe(35);
    expect(allFunc.sig.agentic).toEqual(allNeutral.sig.agentic);
    expect(allCustom.sig.agentic).toEqual(allNeutral.sig.agentic);
    expect(allFunc.overall).toBe(allNeutral.overall);
    expect(allCustom.overall).toBe(allNeutral.overall);
  });
});
