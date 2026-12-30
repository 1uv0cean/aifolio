import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  classifyTimestamp,
  createEmptySignal,
  fingerprintFileHeadTail,
  hasAsciiUnicodeEscape,
  isNonEmptyRegularFile,
  makeWindowKey,
  runWithConcurrency,
  statRegularFile,
  streamJsonlBytes,
  walkFilesSafeAsync,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

const PARSER_VERSION = 6;

const B_SESSION_META = Buffer.from("session_meta");
const B_TURN_CONTEXT = Buffer.from("turn_context");
const B_TOKEN_COUNT = Buffer.from("token_count");
const B_COLLAB_MODE = Buffer.from("collaboration_mode");
const B_FUNCTION_CALL = Buffer.from("function_call");
const B_CUSTOM_TOOL_CALL = Buffer.from("custom_tool_call");
const B_LOCAL_SHELL_CALL = Buffer.from("local_shell_call");
const B_FUNC_CALL_OUTPUT = Buffer.from("function_call_output");
const B_CUSTOM_CALL_OUTPUT = Buffer.from("custom_tool_call_output");
const B_TASK_STARTED = Buffer.from("task_started");

export interface SkippableCodexOutput {
  skippable: true;
  tsStart: number;
  tsEnd: number;
  callIdStart: number;
  callIdEnd: number;
}

function skipWs(buf: Buffer, pos: number): number {
  const len = buf.length;
  while (pos < len) {
    const b = buf[pos];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) pos += 1;
    else break;
  }
  return pos;
}

function isHexDigit(b: number): boolean {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66);
}

function scanJsonString(
  buf: Buffer,
  pos: number
): { next: number; start: number; end: number; hasEscape: boolean } | null {
  const len = buf.length;
  if (pos >= len || buf[pos] !== 0x22) return null;
  let i = pos + 1;
  let hasEscape = false;
  while (i < len) {
    const b = buf[i];
    if (b === 0x22) return { next: i + 1, start: pos + 1, end: i, hasEscape };
    if (b < 0x20) return null;
    if (b === 0x5c) {
      hasEscape = true;
      i += 1;
      if (i >= len) return null;
      const esc = buf[i];
      if (
        esc === 0x22 || // "
        esc === 0x5c || // \
        esc === 0x2f || // /
        esc === 0x62 || // b
        esc === 0x66 || // f
        esc === 0x6e || // n
        esc === 0x72 || // r
        esc === 0x74 // t
      ) {
        i += 1;
        continue;
      }
      if (esc === 0x75) {
        if (i + 4 >= len) return null;
        if (
          !isHexDigit(buf[i + 1]) ||
          !isHexDigit(buf[i + 2]) ||
          !isHexDigit(buf[i + 3]) ||
          !isHexDigit(buf[i + 4])
        ) {
          return null;
        }
        i += 5;
        continue;
      }
      return null;
    }
    i += 1;
  }
  return null;
}

function skipJsonNumber(buf: Buffer, pos: number): number {
  const len = buf.length;
  if (pos < len && buf[pos] === 0x2d) pos += 1;
  if (pos >= len) return -1;
  if (buf[pos] === 0x30) {
    pos += 1;
    if (pos < len && buf[pos] >= 0x30 && buf[pos] <= 0x39) return -1;
  } else if (buf[pos] >= 0x31 && buf[pos] <= 0x39) {
    pos += 1;
    while (pos < len && buf[pos] >= 0x30 && buf[pos] <= 0x39) pos += 1;
  } else {
    return -1;
  }
  if (pos < len && buf[pos] === 0x2e) {
    pos += 1;
    if (pos >= len || buf[pos] < 0x30 || buf[pos] > 0x39) return -1;
    while (pos < len && buf[pos] >= 0x30 && buf[pos] <= 0x39) pos += 1;
  }
  if (pos < len && (buf[pos] === 0x65 || buf[pos] === 0x45)) {
    pos += 1;
    if (pos < len && (buf[pos] === 0x2b || buf[pos] === 0x2d)) pos += 1;
    if (pos >= len || buf[pos] < 0x30 || buf[pos] > 0x39) return -1;
    while (pos < len && buf[pos] >= 0x30 && buf[pos] <= 0x39) pos += 1;
  }
  return pos;
}

function matchAsciiLiteral(buf: Buffer, pos: number, lit: string): number {
  if (pos + lit.length > buf.length) return -1;
  for (let i = 0; i < lit.length; i++) {
    if (buf[pos + i] !== lit.charCodeAt(i)) return -1;
  }
  return pos + lit.length;
}

function skipJsonValue(buf: Buffer, pos: number, depth: number): number {
  if (depth > 64) return -1;
  pos = skipWs(buf, pos);
  if (pos >= buf.length) return -1;
  const b = buf[pos];
  if (b === 0x22) {
    const s = scanJsonString(buf, pos);
    return s ? s.next : -1;
  }
  if (b === 0x7b) {
    pos = skipWs(buf, pos + 1);
    if (pos >= buf.length) return -1;
    if (buf[pos] === 0x7d) return pos + 1;
    while (true) {
      const k = scanJsonString(buf, pos);
      if (!k) return -1;
      pos = skipWs(buf, k.next);
      if (pos >= buf.length || buf[pos] !== 0x3a) return -1;
      pos = skipJsonValue(buf, pos + 1, depth + 1);
      if (pos < 0) return -1;
      pos = skipWs(buf, pos);
      if (pos >= buf.length) return -1;
      if (buf[pos] === 0x7d) return pos + 1;
      if (buf[pos] !== 0x2c) return -1;
      pos = skipWs(buf, pos + 1);
    }
  }
  if (b === 0x5b) {
    pos = skipWs(buf, pos + 1);
    if (pos >= buf.length) return -1;
    if (buf[pos] === 0x5d) return pos + 1;
    while (true) {
      pos = skipJsonValue(buf, pos, depth + 1);
      if (pos < 0) return -1;
      pos = skipWs(buf, pos);
      if (pos >= buf.length) return -1;
      if (buf[pos] === 0x5d) return pos + 1;
      if (buf[pos] !== 0x2c) return -1;
      pos = skipWs(buf, pos + 1);
    }
  }
  if (b === 0x74) return matchAsciiLiteral(buf, pos, "true");
  if (b === 0x66) return matchAsciiLiteral(buf, pos, "false");
  if (b === 0x6e) return matchAsciiLiteral(buf, pos, "null");
  if (b === 0x2d || (b >= 0x30 && b <= 0x39)) return skipJsonNumber(buf, pos);
  return -1;
}

function bufEqualsAscii(buf: Buffer, start: number, end: number, expected: string): boolean {
  if (end - start !== expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (buf[start + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Strict RFC 8259 byte-level structural inspector for Codex JSONL rows.
 * Returns metadata ONLY when the entire line is a valid JSON object whose
 * effective top-level `type` is `"response_item"`, effective `payload.type`
 * is `"function_call_output"` or `"custom_tool_call_output"`, and `timestamp`
 * is an unescaped string. On any ambiguity, escape, duplicate payload issue,
 * or malformed syntax, returns null so the caller falls back to JSON.parse.
 */
export function inspectSkippableCodexOutput(buf: Buffer): SkippableCodexOutput | null {
  let pos = skipWs(buf, 0);
  if (pos >= buf.length || buf[pos] !== 0x7b) return null;
  pos = skipWs(buf, pos + 1);
  if (pos >= buf.length || buf[pos] === 0x7d) return null;

  let topType: "none" | "response_item" | "other" = "none";
  let tsStart = -1;
  let tsEnd = -1;
  let payloadType: "none" | "output" | "other" = "none";
  let callIdStart = -1;
  let callIdEnd = -1;

  while (true) {
    const key = scanJsonString(buf, pos);
    if (!key || key.hasEscape) return null;
    pos = skipWs(buf, key.next);
    if (pos >= buf.length || buf[pos] !== 0x3a) return null;
    pos = skipWs(buf, pos + 1);
    if (pos >= buf.length) return null;

    if (bufEqualsAscii(buf, key.start, key.end, "type")) {
      const val = scanJsonString(buf, pos);
      if (!val || val.hasEscape) return null;
      topType = bufEqualsAscii(buf, val.start, val.end, "response_item") ? "response_item" : "other";
      pos = val.next;
    } else if (bufEqualsAscii(buf, key.start, key.end, "timestamp")) {
      const val = scanJsonString(buf, pos);
      if (!val || val.hasEscape) return null;
      tsStart = val.start;
      tsEnd = val.end;
      pos = val.next;
    } else if (bufEqualsAscii(buf, key.start, key.end, "payload")) {
      payloadType = "none";
      callIdStart = -1;
      callIdEnd = -1;
      if (buf[pos] === 0x7b) {
        pos = skipWs(buf, pos + 1);
        if (pos >= buf.length) return null;
        if (buf[pos] === 0x7d) {
          pos += 1;
        } else {
          while (true) {
            const pk = scanJsonString(buf, pos);
            if (!pk || pk.hasEscape) return null;
            pos = skipWs(buf, pk.next);
            if (pos >= buf.length || buf[pos] !== 0x3a) return null;
            pos = skipWs(buf, pos + 1);
            if (pos >= buf.length) return null;

            if (bufEqualsAscii(buf, pk.start, pk.end, "type")) {
              const pv = scanJsonString(buf, pos);
              if (!pv || pv.hasEscape) return null;
              payloadType =
                bufEqualsAscii(buf, pv.start, pv.end, "function_call_output") ||
                bufEqualsAscii(buf, pv.start, pv.end, "custom_tool_call_output")
                  ? "output"
                  : "other";
              pos = pv.next;
            } else if (bufEqualsAscii(buf, pk.start, pk.end, "call_id")) {
              const pv = scanJsonString(buf, pos);
              if (!pv || pv.hasEscape) return null;
              callIdStart = pv.start;
              callIdEnd = pv.end;
              pos = pv.next;
            } else {
              pos = skipJsonValue(buf, pos, 2);
              if (pos < 0) return null;
            }
            pos = skipWs(buf, pos);
            if (pos >= buf.length) return null;
            if (buf[pos] === 0x7d) {
              pos += 1;
              break;
            }
            if (buf[pos] !== 0x2c) return null;
            pos = skipWs(buf, pos + 1);
          }
        }
      } else {
        pos = skipJsonValue(buf, pos, 1);
        if (pos < 0) return null;
      }
    } else {
      pos = skipJsonValue(buf, pos, 1);
      if (pos < 0) return null;
    }

    pos = skipWs(buf, pos);
    if (pos >= buf.length) return null;
    if (buf[pos] === 0x7d) {
      pos += 1;
      break;
    }
    if (buf[pos] !== 0x2c) return null;
    pos = skipWs(buf, pos + 1);
  }

  pos = skipWs(buf, pos);
  if (pos !== buf.length) return null;
  if (topType !== "response_item" || payloadType !== "output" || tsStart < 0) return null;
  return { skippable: true, tsStart, tsEnd, callIdStart, callIdEnd };
}

const EXACT_EDIT_TOOLS = new Set([
  "apply_patch",
  "edit_file",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "create_file",
  "edit",
  "write",
  "patch",
]);

interface CodexCachedFile {
  activeDates: string[];
  hasActivity: boolean;
  toolCalls: number;
  usedPlan: boolean;
  usedSubagent: boolean;
  usedEdit: boolean;
  verifyAttemptedAfterLastEdit: boolean;
  verifyPassedAfterLastEdit: boolean;
  verifyUnknownAfterLastEdit: boolean;
  tokenTurns: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  tiers: { frontier: number; balanced: number; fast: number; unknown: number };
  sessionMetaTier: "frontier" | "balanced" | "fast" | "unknown" | null;
  spectrum: {
    feature: number;
    debug: number;
    testVerify: number;
    refactor: number;
    designReview: number;
    unclassified: number;
  };
  sawPatchOrTool: boolean;
  oversizedLines: number;
  parseErrors: number;
  undatedRecords: number;
  earliestFutureTsMs: number | null;
  latestIncludedTsMs: number | null;
  readFailed: boolean;
}

function parseTomlMcpServers(tomlPath: string, signal: ToolScanSignal, seen: Set<string>): void {
  try {
    if (!isNonEmptyRegularFile(tomlPath)) return;
    const content = fs.readFileSync(tomlPath, "utf8");
    const lines = content.split(/\r?\n/);
    let curName: string | null = null;
    let curHasEndpoint = false;
    let curDisabled = false;

    const flush = () => {
      if (!curName || curDisabled || !curHasEndpoint || seen.has(curName)) return;
      seen.add(curName);
      signal.harness.mcpRegistrations += 1;
      addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(curName));
    };

    for (const line of lines) {
      const trimmed = line.trim();
      const hdr = trimmed.match(/^\[mcp_servers\.([^\].\s"]+|"[^"]+")\]\s*(?:#.*)?$/);
      if (hdr) {
        flush();
        curName = hdr[1].replace(/^"|"$/g, "");
        curHasEndpoint = false;
        curDisabled = false;
        continue;
      }
      if (/^\[/.test(trimmed)) {
        flush();
        curName = null;
        continue;
      }
      if (!curName || trimmed.startsWith("#")) continue;
      if (/^enabled\s*=\s*false\b/i.test(trimmed)) {
        curDisabled = true;
      } else {
        const ep = trimmed.match(/^(?:command|url)\s*=\s*(?:"([^"]*)"|'([^']*)')/);
        if (ep) {
          const val = (ep[1] ?? ep[2] ?? "").trim();
          if (val.length > 0) curHasEndpoint = true;
        }
      }
    }
    flush();
  } catch {
    // Ignore unreadable config.toml.
  }
}

export const codexAdapter: ToolAdapter = {
  id: "codex",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const codexDir = path.join(opts.homeDir, ".codex");
    const sessionsDir = path.join(codexDir, "sessions");
    const seenMcp = new Set<string>();
    const seenInst = new Set<string>();

    const checkInst = (filePath: string) => {
      const norm = process.platform === "win32" ? filePath.toLowerCase() : filePath;
      if (seenInst.has(norm)) return;
      if (isNonEmptyRegularFile(filePath)) {
        seenInst.add(norm);
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "AGENTS.md");
      }
    };

    checkInst(path.join(codexDir, "AGENTS.md"));
    parseTomlMcpServers(path.join(codexDir, "config.toml"), signal, seenMcp);
    for (const projDir of opts.projectDirs) {
      checkInst(path.join(projDir, "AGENTS.md"));
    }

    const walked = await walkFilesSafeAsync(sessionsDir, {
      maxDepth: 5,
      maxFiles: 1500,
      maxVisitedEntries: 15_000,
      minMtimeMs: opts.cutoffMs,
      matchName: (_full, name) => name.endsWith(".jsonl") || name.endsWith(".zst"),
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    const jsonlFiles = walked.files.filter((f) => f.path.endsWith(".jsonl"));
    const zstCount = walked.files.length - jsonlFiles.length;
    signal.coverage.skippedArchives += zstCount;

    if (walked.files.length === 0 && !fs.existsSync(codexDir)) return signal;

    const windowKey = makeWindowKey(opts.cutoffMs, opts.nowMs);
    const perFileResults: CodexCachedFile[] = [];

    const cacheEnabled = opts.cache?.isEnabled() === true;
    await runWithConcurrency(jsonlFiles, opts.ioConcurrency ?? 6, async (entry) => {
      const fp = cacheEnabled ? ((await fingerprintFileHeadTail(entry.path, entry.size)) ?? "") : "";
      const cached = cacheEnabled
        ? opts.cache?.get<CodexCachedFile>(
            this.id,
            PARSER_VERSION,
            entry.path,
            { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs, fp },
            windowKey,
            opts.nowMs
          )
        : null;
      if (cached) {
        perFileResults.push(cached);
        return;
      }

      const dates = new Set<string>();
      const seenCallIds = new Set<string>();
      const verifyCalls = new Map<string, "attempted" | "passed" | "failed" | "conflict">();
      const verifyCallIdBufs = new Map<string, Buffer>();
      let lastVerifyCallId: string | null = null;
      let prevTotalInput = 0;
      let prevTotalCached = 0;
      let prevTotalOutput = 0;
      let cumTurns = 0;
      let cumInput = 0;
      let cumCached = 0;
      let cumOutput = 0;
      let pendingTurns = 0;
      let pendingInput = 0;
      let pendingCached = 0;
      let pendingOutput = 0;
      let turnContextCount = 0;

      const fileData: CodexCachedFile = {
        activeDates: [],
        hasActivity: false,
        toolCalls: 0,
        usedPlan: false,
        usedSubagent: false,
        usedEdit: false,
        verifyAttemptedAfterLastEdit: false,
        verifyPassedAfterLastEdit: false,
        verifyUnknownAfterLastEdit: false,
        tokenTurns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0 },
        sessionMetaTier: null,
        spectrum: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
        sawPatchOrTool: false,
        oversizedLines: 0,
        parseErrors: 0,
        undatedRecords: 0,
        earliestFutureTsMs: null,
        latestIncludedTsMs: null,
        readFailed: false,
      };

      const stats = await streamJsonlBytes(
        entry.path,
        (rec) => {
          const type = typeof rec.type === "string" ? rec.type : "";
          const payload = (rec.payload && typeof rec.payload === "object"
            ? rec.payload
            : {}) as Record<string, unknown>;
          const tc = classifyTimestamp(rec.timestamp, opts.nowMs);

          if (tc.kind === "future") {
            if (tc.rawMs !== null && (fileData.earliestFutureTsMs === null || tc.rawMs < fileData.earliestFutureTsMs)) {
              fileData.earliestFutureTsMs = tc.rawMs;
            }
            return;
          }

          if (type === "session_meta") {
            // Metadata model is stored only as fallback — never added into turn_context tier counts!
            // Record its timestamp so reverse-clock scans invalidate stale fallback tiers.
            if (tc.kind === "ok" && typeof payload.model === "string") {
              fileData.sessionMetaTier = classifyModelTier(payload.model);
              if (tc.ms !== null && (fileData.latestIncludedTsMs === null || tc.ms > fileData.latestIncludedTsMs)) {
                fileData.latestIncludedTsMs = tc.ms;
              }
            }
            return;
          }

          if (tc.ms === null) {
            fileData.undatedRecords += 1;
            return;
          }
          const tsMs = tc.ms;

          // Update cumulative token baseline from pre-window records without counting them (explicit finite 0 resets!).
          if (tsMs < opts.cutoffMs) {
            if (type === "event_msg" && payload.type === "token_count" && payload.info && typeof payload.info === "object") {
              const info = payload.info as Record<string, unknown>;
              if (info.total_token_usage && typeof info.total_token_usage === "object") {
                const tu = info.total_token_usage as Record<string, unknown>;
                const nIn = Number(tu.input_tokens);
                const nCa = Number(tu.cached_input_tokens);
                const nOut = Number(tu.output_tokens);
                if (tu.input_tokens !== undefined && Number.isFinite(nIn) && nIn >= 0) prevTotalInput = nIn;
                if (tu.cached_input_tokens !== undefined && Number.isFinite(nCa) && nCa >= 0) prevTotalCached = nCa;
                if (tu.output_tokens !== undefined && Number.isFinite(nOut) && nOut >= 0) prevTotalOutput = nOut;
              }
            }
            return;
          }

          if (tsMs > opts.nowMs) return;
          if (fileData.latestIncludedTsMs === null || tsMs > fileData.latestIncludedTsMs) {
            fileData.latestIncludedTsMs = tsMs;
          }

          const iso = new Date(tsMs).toISOString().slice(0, 10);

          if (type === "turn_context") {
            turnContextCount += 1;
            fileData.hasActivity = true;
            dates.add(iso);
            if (typeof payload.model === "string") {
              fileData.tiers[classifyModelTier(payload.model)] += 1;
            }
            const collab = payload.collaboration_mode;
            if (collab && typeof collab === "object") {
              const mode = String((collab as Record<string, unknown>).mode || "").toLowerCase();
              if (mode.includes("plan")) fileData.usedPlan = true;
            } else if (typeof collab === "string" && collab.toLowerCase().includes("plan")) {
              fileData.usedPlan = true;
            }
            return;
          }

          if (type === "event_msg") {
            const evType = typeof payload.type === "string" ? payload.type : "";
            if (
              typeof payload.collaboration_mode_kind === "string" &&
              /plan/i.test(payload.collaboration_mode_kind)
            ) {
              fileData.usedPlan = true;
              dates.add(iso);
            }
            if (evType === "token_count" && payload.info && typeof payload.info === "object") {
              const info = payload.info as Record<string, unknown>;
              if (info.total_token_usage && typeof info.total_token_usage === "object") {
                // Cumulative total_token_usage subsumes any preceding last_token_usage-only increments.
                pendingTurns = 0;
                pendingInput = 0;
                pendingCached = 0;
                pendingOutput = 0;
                const tu = info.total_token_usage as Record<string, unknown>;
                const totalIn = Number(tu.input_tokens) || 0;
                const totalCached = Number(tu.cached_input_tokens) || 0;
                const totalOut = Number(tu.output_tokens) || 0;
                const deltaIn = totalIn >= prevTotalInput ? totalIn - prevTotalInput : totalIn;
                const deltaCached = totalCached >= prevTotalCached ? totalCached - prevTotalCached : totalCached;
                const deltaOut = totalOut >= prevTotalOutput ? totalOut - prevTotalOutput : totalOut;
                prevTotalInput = totalIn;
                prevTotalCached = totalCached;
                prevTotalOutput = totalOut;
                if (deltaIn + deltaOut > 0) {
                  const clampedCached = Math.min(deltaCached, deltaIn);
                  fileData.hasActivity = true;
                  dates.add(iso);
                  cumTurns += 1;
                  cumInput += Math.max(0, deltaIn - clampedCached);
                  cumCached += clampedCached;
                  cumOutput += deltaOut;
                }
              } else if (info.last_token_usage && typeof info.last_token_usage === "object") {
                const lu = info.last_token_usage as Record<string, unknown>;
                const inp = Number(lu.input_tokens) || 0;
                const cached = Math.min(Number(lu.cached_input_tokens) || 0, inp);
                const out = Number(lu.output_tokens) || 0;
                if (inp + out > 0) {
                  fileData.hasActivity = true;
                  dates.add(iso);
                  pendingTurns += 1;
                  pendingInput += Math.max(0, inp - cached);
                  pendingCached += cached;
                  pendingOutput += out;
                }
              }
            }
            return;
          }

          if (type === "response_item") {
            const pType = typeof payload.type === "string" ? payload.type : "";
            if (pType === "function_call_output" || pType === "custom_tool_call_output") {
              const callId = typeof payload.call_id === "string" ? payload.call_id : "";
              if (callId && verifyCalls.has(callId)) {
                const outStr = typeof payload.output === "string" ? payload.output : "";
                const hasExit0 =
                  /(?:^|\r?\n)\s*(?:process\s+exited\s+with\s+code\s+|exit(?:ed|_code)?["']?\s*[:=]\s*)0\b/im.test(
                    outStr
                  );
                const hasExitNonZero =
                  /(?:^|\r?\n)\s*(?:process\s+exited\s+with\s+code\s+|exit(?:ed|_code)?["']?\s*[:=]\s*)[1-9]\d*\b/im.test(
                    outStr
                  );
                const prev = verifyCalls.get(callId);
                if (prev === "conflict") {
                  // Keep conflicting outcome irreversible for this call_id.
                } else if (hasExit0 && hasExitNonZero) {
                  verifyCalls.set(callId, "conflict");
                } else if (hasExit0) {
                  verifyCalls.set(callId, prev === "failed" ? "conflict" : "passed");
                } else if (hasExitNonZero) {
                  verifyCalls.set(callId, prev === "passed" ? "conflict" : "failed");
                }
              }
              return;
            }

            if (pType === "function_call" || pType === "custom_tool_call" || pType === "local_shell_call") {
              const callId = typeof payload.call_id === "string" ? payload.call_id : "";
              if (callId) {
                if (seenCallIds.has(callId)) return;
                seenCallIds.add(callId);
              }
              fileData.hasActivity = true;
              dates.add(iso);
              fileData.toolCalls += 1;
              const name = typeof payload.name === "string" ? payload.name.toLowerCase() : "";
              if (/^(?:spawn_agent|invoke_subagent|subagent)$/.test(name)) {
                fileData.usedSubagent = true;
                fileData.spectrum.designReview += 1;
              } else if (EXACT_EDIT_TOOLS.has(name)) {
                fileData.usedEdit = true;
                fileData.sawPatchOrTool = true;
                fileData.verifyAttemptedAfterLastEdit = false;
                fileData.verifyPassedAfterLastEdit = false;
                fileData.verifyUnknownAfterLastEdit = false;
                lastVerifyCallId = null;
                fileData.spectrum.feature += 1;
              } else if (/^(?:shell|shell_command|exec_command|exec|bash|command|local_shell)$/.test(name)) {
                let rawCmd = "";
                if (typeof payload.arguments === "string") {
                  try {
                    const parsedArgs = JSON.parse(payload.arguments) as Record<string, unknown>;
                    if (typeof parsedArgs.command === "string") rawCmd = parsedArgs.command;
                    else if (typeof parsedArgs.cmd === "string") rawCmd = parsedArgs.cmd;
                    else if (Array.isArray(parsedArgs.command)) rawCmd = parsedArgs.command.join(" ");
                  } catch {
                    rawCmd = payload.arguments;
                  }
                }
                const cat = classifyShellCommand(rawCmd);
                if (cat === "test" || cat === "build" || cat === "lint") {
                  fileData.spectrum.testVerify += 1;
                  if (fileData.usedEdit) {
                    fileData.verifyAttemptedAfterLastEdit = true;
                    if (callId) {
                      verifyCalls.set(callId, "attempted");
                      verifyCallIdBufs.set(callId, Buffer.from(callId, "utf8"));
                      lastVerifyCallId = callId;
                    } else {
                      lastVerifyCallId = null;
                    }
                  }
                } else if (cat === "debug") {
                  fileData.spectrum.debug += 1;
                } else if (cat === "refactor") {
                  fileData.spectrum.refactor += 1;
                } else {
                  fileData.spectrum.unclassified += 1;
                }
              } else {
                fileData.spectrum.unclassified += 1;
              }
            }
          }
        },
        {
          byteFilter: (lineBuf) => {
            const hasOutputMarker =
              lineBuf.indexOf(B_FUNC_CALL_OUTPUT) !== -1 || lineBuf.indexOf(B_CUSTOM_CALL_OUTPUT) !== -1;
            if (hasOutputMarker) {
              const inspected = inspectSkippableCodexOutput(lineBuf);
              if (!inspected) return true;
              const tc = classifyTimestamp(
                lineBuf.subarray(inspected.tsStart, inspected.tsEnd).toString("utf8"),
                opts.nowMs
              );
              if (tc.kind !== "ok") return true;
              if (verifyCallIdBufs.size > 0 && inspected.callIdStart >= 0) {
                const callIdSlice = lineBuf.subarray(inspected.callIdStart, inspected.callIdEnd);
                for (const idBuf of verifyCallIdBufs.values()) {
                  if (idBuf.equals(callIdSlice)) return true;
                }
              }
              if (
                tc.ms !== null &&
                tc.ms >= opts.cutoffMs &&
                tc.ms <= opts.nowMs &&
                (fileData.latestIncludedTsMs === null || tc.ms > fileData.latestIncludedTsMs)
              ) {
                fileData.latestIncludedTsMs = tc.ms;
              }
              return false;
            }
            if (hasAsciiUnicodeEscape(lineBuf)) return true;
            return (
              lineBuf.indexOf(B_SESSION_META) !== -1 ||
              lineBuf.indexOf(B_TURN_CONTEXT) !== -1 ||
              lineBuf.indexOf(B_TOKEN_COUNT) !== -1 ||
              lineBuf.indexOf(B_COLLAB_MODE) !== -1 ||
              lineBuf.indexOf(B_FUNCTION_CALL) !== -1 ||
              lineBuf.indexOf(B_CUSTOM_TOOL_CALL) !== -1 ||
              lineBuf.indexOf(B_LOCAL_SHELL_CALL) !== -1 ||
              lineBuf.indexOf(B_TASK_STARTED) !== -1
            );
          },
        }
      );

      fileData.tokenTurns = cumTurns + pendingTurns;
      fileData.inputTokens = cumInput + pendingInput;
      fileData.cacheReadTokens = cumCached + pendingCached;
      fileData.outputTokens = cumOutput + pendingOutput;

      if (fileData.verifyAttemptedAfterLastEdit) {
        if (lastVerifyCallId && verifyCalls.has(lastVerifyCallId)) {
          const outcome = verifyCalls.get(lastVerifyCallId);
          if (outcome === "passed") fileData.verifyPassedAfterLastEdit = true;
          else if (outcome === "attempted" || outcome === "conflict") fileData.verifyUnknownAfterLastEdit = true;
        } else {
          fileData.verifyUnknownAfterLastEdit = true;
        }
      }

      // Substantive activity check (session_meta alone does NOT count as active session).
      fileData.hasActivity = fileData.toolCalls > 0 || fileData.tokenTurns > 0 || turnContextCount > 0;
      fileData.activeDates = [...dates].sort();
      fileData.oversizedLines = stats.oversizedLines;
      fileData.parseErrors = stats.parseErrors;
      fileData.readFailed = stats.readFailed;

      if (!fileData.readFailed && fp) {
        const after = statRegularFile(entry.path);
        if (
          after &&
          after.size === entry.size &&
          after.mtimeMs === entry.mtimeMs &&
          (entry.ctimeMs === undefined || after.ctimeMs === entry.ctimeMs)
        ) {
          opts.cache?.set(
            this.id,
            PARSER_VERSION,
            entry.path,
            { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: after.ctimeMs, fp },
            fileData,
            windowKey,
            fileData.earliestFutureTsMs,
            fileData.latestIncludedTsMs
          );
        }
      }
      perFileResults.push(fileData);
    });

    const cutoffIso = opts.cutoffMs > 0 ? new Date(opts.cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
    const endIso = new Date(opts.nowMs).toISOString().slice(0, 10);
    let sawPatchOrTool = false;
    let sawSubagent = false;
    let sawPlan = false;
    let anyTurnTier = false;
    const sessionMetaFallback = { frontier: 0, balanced: 0, fast: 0, unknown: 0 };

    for (const f of perFileResults) {
      signal.coverage.skippedOversizedLines += f.oversizedLines;
      signal.coverage.undatedRecords += f.undatedRecords;
      signal.coverage.skippedUnreadable += f.parseErrors;
      if (f.readFailed) signal.coverage.skippedUnreadable += 1;
      if (!f.hasActivity) continue;
      const sessionDate = f.activeDates.find((d) => d >= cutoffIso && d <= endIso) ?? null;
      if (!sessionDate) continue;

      signal.sessions += 1;
      signal.activeDates[sessionDate] = (signal.activeDates[sessionDate] ?? 0) + 1;
      signal.agentic.tasks += 1;
      signal.agentic.totalToolCalls += f.toolCalls;
      if (f.usedPlan) {
        signal.agentic.planModeTasks += 1;
        sawPlan = true;
      }
      if (f.usedSubagent) {
        signal.agentic.subagentParentTasks += 1;
        sawSubagent = true;
      }
      if (f.usedEdit) {
        signal.agentic.editTasks += 1;
        if (f.verifyAttemptedAfterLastEdit) {
          signal.agentic.verifyAttemptedAfterLastEditTasks += 1;
          if (f.verifyPassedAfterLastEdit) signal.agentic.verifyPassedAfterLastEditTasks += 1;
          else if (f.verifyUnknownAfterLastEdit) signal.agentic.verifyUnknownOutcomeTasks += 1;
        }
      }
      if (f.sawPatchOrTool) sawPatchOrTool = true;

      const fileTurnTiers = f.tiers.frontier + f.tiers.balanced + f.tiers.fast + f.tiers.unknown;
      if (fileTurnTiers > 0) {
        anyTurnTier = true;
        signal.modelTiers.frontier += f.tiers.frontier;
        signal.modelTiers.balanced += f.tiers.balanced;
        signal.modelTiers.fast += f.tiers.fast;
        signal.modelTiers.unknown += f.tiers.unknown;
      } else if (f.sessionMetaTier) {
        sessionMetaFallback[f.sessionMetaTier] += 1;
      }

      if (f.tokenTurns > 0) {
        signal.tokenUsage.available = true;
        signal.tokenUsage.turns += f.tokenTurns;
        signal.tokenUsage.inputTokens += f.inputTokens;
        signal.tokenUsage.cacheReadTokens += f.cacheReadTokens;
        signal.tokenUsage.outputTokens += f.outputTokens;
      }

      signal.spectrum.feature += f.spectrum.feature;
      signal.spectrum.debug += f.spectrum.debug;
      signal.spectrum.testVerify += f.spectrum.testVerify;
      signal.spectrum.refactor += f.spectrum.refactor;
      signal.spectrum.designReview += f.spectrum.designReview;
      signal.spectrum.unclassified += f.spectrum.unclassified;
    }

    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "direct";
      signal.reasonCode = zstCount > 0 || signal.coverage.truncated ? "partial_scan" : "ok";
      if (anyTurnTier) {
        signal.modelTiers.unit = "turn";
      } else {
        const fbTotal =
          sessionMetaFallback.frontier +
          sessionMetaFallback.balanced +
          sessionMetaFallback.fast +
          sessionMetaFallback.unknown;
        if (fbTotal > 0) {
          signal.modelTiers.frontier = sessionMetaFallback.frontier;
          signal.modelTiers.balanced = sessionMetaFallback.balanced;
          signal.modelTiers.fast = sessionMetaFallback.fast;
          signal.modelTiers.unknown = sessionMetaFallback.unknown;
          signal.modelTiers.unit = "session";
        } else {
          signal.modelTiers.unit = "none";
        }
      }
      if (sawPatchOrTool) addUnique(signal.modes, "patch");
      if (sawPlan) addUnique(signal.modes, "plan");
      if (sawSubagent) addUnique(signal.modes, "multi_agent");
      if (signal.modes.length === 0) addUnique(signal.modes, "chat");
    } else if (zstCount > 0) {
      signal.detected = true;
      signal.telemetryLevel = "metadata_only";
      signal.reasonCode = "archives_unparsed";
      signal.sessions = 0;
    } else if (signal.harness.instructionFiles > 0 || signal.harness.mcpRegistrations > 0 || fs.existsSync(codexDir)) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
