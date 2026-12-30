import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import { classifyTimestamp, streamJsonlBytes } from "./types.js";

export interface ClaudeCachedFile {
  isSubagent: boolean;
  startDate: string | null;
  activeDates: string[];
  assistantTurns: number;
  toolCalls: number;
  usedPlan: boolean;
  usedSubagent: boolean;
  usedEdit: boolean;
  verifyAttemptedAfterLastEdit: boolean;
  verifyPassedAfterLastEdit: boolean;
  verifyUnknownAfterLastEdit: boolean;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  tokenTurns: number;
  tiers: { frontier: number; balanced: number; fast: number; unknown: number };
  spectrum: {
    feature: number;
    debug: number;
    testVerify: number;
    refactor: number;
    designReview: number;
    unclassified: number;
  };
  mcpCategories: string[];
  modes: { agentic: boolean; plan: boolean; mcp: boolean; subagent: boolean };
  oversizedLines: number;
  parseErrors: number;
  undatedRecords: number;
  earliestFutureTsMs: number | null;
  latestIncludedTsMs: number | null;
  readFailed: boolean;
}

// Spacing-tolerant byte pre-filter buffers; any `\u` escape falls through to JSON.parse (zero false negatives).
const Q_TYPE = Buffer.from('"type"');
const Q_ASSISTANT = Buffer.from('"assistant"');
const B_TOOL_RESULT = Buffer.from("tool_result");
const B_PERMISSION_MODE = Buffer.from("permissionMode");
const B_ESCAPED_U = Buffer.from("\\u");

function isJsonWs(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a;
}

function hasJsonStringField(buf: Buffer, quotedKey: Buffer, quotedVal: Buffer): boolean {
  let from = 0;
  const kLen = quotedKey.length;
  const vLen = quotedVal.length;
  while (from <= buf.length - kLen - 1 - vLen) {
    const idx = buf.indexOf(quotedKey, from);
    if (idx === -1) return false;
    let p = idx + kLen;
    while (p < buf.length && isJsonWs(buf[p])) p += 1;
    if (p < buf.length && buf[p] === 0x3a) {
      p += 1;
      while (p < buf.length && isJsonWs(buf[p])) p += 1;
      if (p + vLen <= buf.length && buf.compare(quotedVal, 0, vLen, p, p + vLen) === 0) {
        return true;
      }
    }
    from = idx + kLen;
  }
  return false;
}

export async function parseClaudeFile(
  filePath: string,
  cutoffMs: number,
  nowMs: number
): Promise<ClaudeCachedFile> {
  const isSubagent = filePath.includes(`${path.sep}subagents${path.sep}`);
  let earliestDate: string | null = null;
  const dates = new Set<string>();
  const seenMessageIds = new Set<string>();
  const seenToolIds = new Set<string>();
  const verifyCallIds = new Map<string, "attempted" | "passed" | "failed">();
  const verifyIdBufs = new Map<string, Buffer>();
  let lastVerifyCallId: string | null = null;

  const fileData: ClaudeCachedFile = {
    isSubagent,
    startDate: null,
    activeDates: [],
    assistantTurns: 0,
    toolCalls: 0,
    usedPlan: false,
    usedSubagent: false,
    usedEdit: false,
    verifyAttemptedAfterLastEdit: false,
    verifyPassedAfterLastEdit: false,
    verifyUnknownAfterLastEdit: false,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    tokenTurns: 0,
    tiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0 },
    spectrum: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
    mcpCategories: [],
    modes: { agentic: false, plan: false, mcp: false, subagent: isSubagent },
    oversizedLines: 0,
    parseErrors: 0,
    undatedRecords: 0,
    earliestFutureTsMs: null,
    latestIncludedTsMs: null,
    readFailed: false,
  };
  const fileMcpNames = new Set<string>();

  const stats = await streamJsonlBytes(
    filePath,
    (rec) => {
      const recType = typeof rec.type === "string" ? rec.type : "";
      const tc = classifyTimestamp(rec.timestamp, nowMs);

      if (tc.kind === "future") {
        if (tc.rawMs !== null && (fileData.earliestFutureTsMs === null || tc.rawMs < fileData.earliestFutureTsMs)) {
          fileData.earliestFutureTsMs = tc.rawMs;
        }
        return;
      }
      if (tc.ms === null) {
        if (recType === "assistant") {
          fileData.undatedRecords += 1;
        }
        return;
      }
      const tsMs = tc.ms;
      // Strict event-time boundary: never credit out-of-window events!
      if (tsMs < cutoffMs || tsMs > nowMs) {
        return;
      }
      if (fileData.latestIncludedTsMs === null || tsMs > fileData.latestIncludedTsMs) {
        fileData.latestIncludedTsMs = tsMs;
      }

      const iso = new Date(tsMs).toISOString().slice(0, 10);

      if (rec.permissionMode === "plan") {
        fileData.usedPlan = true;
        fileData.modes.plan = true;
        dates.add(iso);
        if (!earliestDate || iso < earliestDate) earliestDate = iso;
      }

      if (recType === "user" && rec.message && typeof rec.message === "object") {
        const msg = rec.message as Record<string, unknown>;
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
              if (verifyCallIds.has(b.tool_use_id)) {
                // Only mark passed when is_error === false explicitly; missing outcome stays attempted/unknown!
                if (b.is_error === true) verifyCallIds.set(b.tool_use_id, "failed");
                else if (b.is_error === false) verifyCallIds.set(b.tool_use_id, "passed");
              }
            }
          }
        }
        return;
      }

      if (recType === "assistant" && rec.message && typeof rec.message === "object") {
        dates.add(iso);
        if (!earliestDate || iso < earliestDate) earliestDate = iso;

        const msg = rec.message as Record<string, unknown>;
        const msgId = typeof msg.id === "string" ? msg.id : "";
        const isNewMsg = !msgId || !seenMessageIds.has(msgId);
        if (msgId) seenMessageIds.add(msgId);

        if (isNewMsg) {
          fileData.assistantTurns += 1;
          if (typeof msg.model === "string") {
            fileData.tiers[classifyModelTier(msg.model)] += 1;
          }
          if (msg.usage && typeof msg.usage === "object") {
            const u = msg.usage as Record<string, unknown>;
            const inp = Number(u.input_tokens) || 0;
            const cacheRead = Number(u.cache_read_input_tokens) || 0;
            const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
            const out = Number(u.output_tokens) || 0;
            if (inp + cacheRead + cacheCreate > 0) {
              fileData.tokenTurns += 1;
              fileData.inputTokens += inp;
              fileData.cacheReadTokens += cacheRead;
              fileData.cacheCreationTokens += cacheCreate;
              fileData.outputTokens += out;
            }
          }
        }

        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type !== "tool_use" || typeof b.name !== "string") continue;

            const callId = typeof b.id === "string" ? b.id : "";
            if (callId) {
              if (seenToolIds.has(callId)) continue;
              seenToolIds.add(callId);
            }

            fileData.toolCalls += 1;
            fileData.modes.agentic = true;
            const toolName = b.name;
            const lower = toolName.toLowerCase();

            if (toolName.startsWith("mcp__")) {
              fileData.modes.mcp = true;
              const segs = toolName.split("__");
              if (segs[1] && !fileMcpNames.has(segs[1])) {
                fileMcpNames.add(segs[1]);
                fileData.mcpCategories.push(categorizeMcpServer(segs[1]));
              }
            }

            if (/(?:^|[-_])(?:enterplanmode|exitplanmode|plan)(?:$|[-_])/.test(lower)) {
              fileData.usedPlan = true;
              fileData.modes.plan = true;
              fileData.spectrum.designReview += 1;
            } else if (/(?:^|[-_])(?:task|agent|subagent|invokesubagent)(?:$|[-_])/.test(lower)) {
              if (!isSubagent) fileData.usedSubagent = true;
              fileData.modes.subagent = true;
              fileData.spectrum.designReview += 1;
            } else if (/^(?:write|edit|multiedit|notebookedit|apply_patch|patch)$/.test(lower)) {
              fileData.usedEdit = true;
              fileData.verifyAttemptedAfterLastEdit = false;
              fileData.verifyPassedAfterLastEdit = false;
              fileData.verifyUnknownAfterLastEdit = false;
              lastVerifyCallId = null;
              fileData.spectrum.feature += 1;
            } else if (/^(?:read|glob|grep|ls|search|websearch|webfetch)$/.test(lower)) {
              fileData.spectrum.debug += 1;
            } else if (/^(?:bash|shell|terminal|powershell|exec)$/.test(lower)) {
              const inp = (b.input && typeof b.input === "object"
                ? (b.input as Record<string, unknown>)
                : {}) as Record<string, unknown>;
              const rawCmd = typeof inp.command === "string" ? inp.command : "";
              const cat = classifyShellCommand(rawCmd);
              if (cat === "test" || cat === "build" || cat === "lint") {
                fileData.spectrum.testVerify += 1;
                if (fileData.usedEdit) {
                  fileData.verifyAttemptedAfterLastEdit = true;
                  if (callId) {
                    verifyCallIds.set(callId, "attempted");
                    verifyIdBufs.set(callId, Buffer.from(callId, "utf8"));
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
      }
    },
    {
      byteFilter: (lineBuf) => {
        // Any Unicode escape sequence falls through to JSON.parse so escaped keys/values/IDs are never skipped!
        if (lineBuf.indexOf(B_ESCAPED_U) !== -1) return true;
        if (hasJsonStringField(lineBuf, Q_TYPE, Q_ASSISTANT)) return true;
        if (lineBuf.indexOf(B_PERMISSION_MODE) !== -1) return true;
        if (verifyIdBufs.size > 0 && lineBuf.indexOf(B_TOOL_RESULT) !== -1) {
          for (const idBuf of verifyIdBufs.values()) {
            if (lineBuf.indexOf(idBuf) !== -1) return true;
          }
        }
        return false;
      },
    }
  );

  if (fileData.verifyAttemptedAfterLastEdit) {
    if (lastVerifyCallId && verifyCallIds.has(lastVerifyCallId)) {
      const outcome = verifyCallIds.get(lastVerifyCallId);
      if (outcome === "passed") fileData.verifyPassedAfterLastEdit = true;
      else if (outcome === "attempted") fileData.verifyUnknownAfterLastEdit = true;
    } else {
      fileData.verifyUnknownAfterLastEdit = true;
    }
  }

  fileData.startDate = earliestDate;
  fileData.activeDates = [...dates].sort();
  fileData.oversizedLines = stats.oversizedLines;
  fileData.parseErrors = stats.parseErrors;
  fileData.readFailed = stats.readFailed;
  return fileData;
}

if (parentPort && workerData && Array.isArray((workerData as { files?: string[] }).files)) {
  const { files, cutoffMs, nowMs } = workerData as { files: string[]; cutoffMs: number; nowMs: number };
  (async () => {
    const out: Array<{ path: string; data: ClaudeCachedFile }> = [];
    for (const f of files) {
      out.push({ path: f, data: await parseClaudeFile(f, cutoffMs, nowMs) });
    }
    parentPort!.postMessage(out);
  })().catch((err) => {
    throw err;
  });
}
