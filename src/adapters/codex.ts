import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  createEmptySignal,
  getTimestampMs,
  isNonEmptyRegularFile,
  runWithConcurrency,
  streamJsonlBytes,
  walkFilesSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

const PARSER_VERSION = 2;

const BYTE_MATCHERS = [
  Buffer.from('"session_meta"'),
  Buffer.from('"turn_context"'),
  Buffer.from('"token_count"'),
  Buffer.from('"collaboration_mode"'),
  Buffer.from('"function_call"'),
  Buffer.from('"custom_tool_call"'),
  Buffer.from('"local_shell_call"'),
  Buffer.from('"function_call_output"'),
  Buffer.from('"custom_tool_call_output"'),
  Buffer.from('"task_started"'),
];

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
  undatedRecords: number;
  readFailed: boolean;
}

function parseTomlMcpServers(tomlPath: string, signal: ToolScanSignal, seen: Set<string>): void {
  try {
    if (!isNonEmptyRegularFile(tomlPath)) return;
    const content = fs.readFileSync(tomlPath, "utf8");
    const re = /^\s*\[mcp_servers\.([^\].\s"]+|"[^"]+")/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const name = m[1].replace(/^"|"$/g, "");
      if (seen.has(name)) continue;
      seen.add(name);
      signal.harness.mcpRegistrations += 1;
      addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
    }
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

    const walked = walkFilesSafe(sessionsDir, {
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
    // Never fabricate balanced tiers or task counts from unparsed .zst archives!
    signal.coverage.skippedArchives += zstCount;

    if (walked.files.length === 0 && !fs.existsSync(codexDir)) return signal;

    const perFileResults: CodexCachedFile[] = [];

    await runWithConcurrency(jsonlFiles, opts.ioConcurrency ?? 6, async (entry) => {
      const cached = opts.cache?.get<CodexCachedFile>(this.id, PARSER_VERSION, entry.path, entry);
      if (cached) {
        perFileResults.push(cached);
        return;
      }

      const dates = new Set<string>();
      const seenCallIds = new Set<string>();
      const verifyCalls = new Map<string, "attempted" | "passed" | "failed">();
      let lastVerifyCallId: string | null = null;
      let prevTotalInput = 0;
      let prevTotalCached = 0;
      let prevTotalOutput = 0;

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
        spectrum: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
        sawPatchOrTool: false,
        oversizedLines: 0,
        undatedRecords: 0,
        readFailed: false,
      };

      const stats = await streamJsonlBytes(
        entry.path,
        (rec) => {
          const tsMs = getTimestampMs(rec.timestamp, opts.nowMs);
          if (tsMs !== null) {
            dates.add(new Date(tsMs).toISOString().slice(0, 10));
          } else {
            fileData.undatedRecords += 1;
          }

          const type = typeof rec.type === "string" ? rec.type : "";
          const payload = (rec.payload && typeof rec.payload === "object"
            ? rec.payload
            : {}) as Record<string, unknown>;

          if (type === "session_meta") {
            fileData.hasActivity = true;
            if (typeof payload.model === "string") {
              fileData.tiers[classifyModelTier(payload.model)] += 1;
            }
            return;
          }

          if (type === "turn_context") {
            fileData.hasActivity = true;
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
            fileData.hasActivity = true;
            const evType = typeof payload.type === "string" ? payload.type : "";
            if (
              typeof payload.collaboration_mode_kind === "string" &&
              /plan/i.test(payload.collaboration_mode_kind)
            ) {
              fileData.usedPlan = true;
            }
            if (evType === "token_count" && payload.info && typeof payload.info === "object") {
              const info = payload.info as Record<string, unknown>;
              if (info.total_token_usage && typeof info.total_token_usage === "object") {
                const tu = info.total_token_usage as Record<string, unknown>;
                const totalIn = Number(tu.input_tokens) || 0;
                const totalCached = Number(tu.cached_input_tokens) || 0;
                const totalOut = Number(tu.output_tokens) || 0;
                // Handle counter resets safely using ordered deltas.
                const deltaIn = totalIn >= prevTotalInput ? totalIn - prevTotalInput : totalIn;
                const deltaCached = totalCached >= prevTotalCached ? totalCached - prevTotalCached : totalCached;
                const deltaOut = totalOut >= prevTotalOutput ? totalOut - prevTotalOutput : totalOut;
                prevTotalInput = totalIn;
                prevTotalCached = totalCached;
                prevTotalOutput = totalOut;
                if (deltaIn + deltaOut > 0) {
                  const clampedCached = Math.min(deltaCached, deltaIn);
                  fileData.tokenTurns += 1;
                  fileData.inputTokens += Math.max(0, deltaIn - clampedCached);
                  fileData.cacheReadTokens += clampedCached;
                  fileData.outputTokens += deltaOut;
                }
              } else if (info.last_token_usage && typeof info.last_token_usage === "object") {
                const lu = info.last_token_usage as Record<string, unknown>;
                const inp = Number(lu.input_tokens) || 0;
                const cached = Math.min(Number(lu.cached_input_tokens) || 0, inp);
                const out = Number(lu.output_tokens) || 0;
                if (inp + out > 0) {
                  fileData.tokenTurns += 1;
                  fileData.inputTokens += Math.max(0, inp - cached);
                  fileData.cacheReadTokens += cached;
                  fileData.outputTokens += out;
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
                if (/exit(?:ed|_code)?["']?\s*[:=]\s*0\b/i.test(outStr)) {
                  verifyCalls.set(callId, "passed");
                } else if (/exit(?:ed|_code)?["']?\s*[:=]\s*[1-9]\d*/i.test(outStr)) {
                  verifyCalls.set(callId, "failed");
                }
              }
              return;
            }

            if (pType === "function_call" || pType === "custom_tool_call" || pType === "local_shell_call") {
              fileData.hasActivity = true;
              const callId = typeof payload.call_id === "string" ? payload.call_id : "";
              if (callId) {
                if (seenCallIds.has(callId)) return;
                seenCallIds.add(callId);
              }
              fileData.toolCalls += 1;
              fileData.sawPatchOrTool = true;
              const name = typeof payload.name === "string" ? payload.name.toLowerCase() : "";
              if (/spawn_agent|invoke_subagent|subagent|collab/.test(name)) {
                fileData.usedSubagent = true;
                fileData.spectrum.designReview += 1;
              } else if (/apply_patch|patch|edit|write/.test(name)) {
                fileData.usedEdit = true;
                fileData.verifyAttemptedAfterLastEdit = false;
                fileData.verifyPassedAfterLastEdit = false;
                fileData.verifyUnknownAfterLastEdit = false;
                lastVerifyCallId = null;
                fileData.spectrum.feature += 1;
              } else if (/shell|exec|bash|command/.test(name)) {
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
        { byteMatchers: BYTE_MATCHERS }
      );

      if (fileData.verifyAttemptedAfterLastEdit) {
        if (lastVerifyCallId && verifyCalls.has(lastVerifyCallId)) {
          const outcome = verifyCalls.get(lastVerifyCallId);
          if (outcome === "passed") fileData.verifyPassedAfterLastEdit = true;
          else if (outcome === "attempted") fileData.verifyUnknownAfterLastEdit = true;
        } else {
          fileData.verifyUnknownAfterLastEdit = true;
        }
      }

      fileData.activeDates = [...dates].sort();
      fileData.oversizedLines = stats.oversizedLines;
      fileData.readFailed = stats.readFailed;

      opts.cache?.set(this.id, PARSER_VERSION, entry.path, entry, fileData);
      perFileResults.push(fileData);
    });

    const cutoffIso = opts.cutoffMs > 0 ? new Date(opts.cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
    const endIso = new Date(opts.nowMs).toISOString().slice(0, 10);
    let sawPatchOrTool = false;
    let sawSubagent = false;
    let sawPlan = false;

    for (const f of perFileResults) {
      signal.coverage.skippedOversizedLines += f.oversizedLines;
      signal.coverage.undatedRecords += f.undatedRecords;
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

      signal.modelTiers.frontier += f.tiers.frontier;
      signal.modelTiers.balanced += f.tiers.balanced;
      signal.modelTiers.fast += f.tiers.fast;
      signal.modelTiers.unknown += f.tiers.unknown;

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
      signal.modelTiers.unit = "turn";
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
