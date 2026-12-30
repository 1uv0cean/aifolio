import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  classifyTimestamp,
  countNonEmptyEntries,
  createEmptySignal,
  fingerprintFileHeadTail,
  makeWindowKey,
  readJsonSafe,
  runWithConcurrency,
  statRegularFile,
  streamJsonlBytes,
  walkFilesSafeAsync,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

const PARSER_VERSION = 5;
const MAX_DIRECT_CANDIDATES = 1000;
const MAX_DIRECT_VISITED = 4000;

const BYTE_MATCHERS = [
  Buffer.from("PLANNER_RESPONSE"),
  Buffer.from("TOOL_CALL"),
  Buffer.from("SUBAGENT"),
  Buffer.from("WORKFLOW"),
  Buffer.from("tool_calls"),
];

interface AgyCachedFile {
  activeDates: string[];
  hasActivity: boolean;
  toolCalls: number;
  usedPlan: boolean;
  usedSubagent: boolean;
  usedEdit: boolean;
  verifyAttemptedAfterLastEdit: boolean;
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
  oversizedLines: number;
  parseErrors: number;
  undatedRecords: number;
  earliestFutureTsMs: number | null;
  latestIncludedTsMs: number | null;
  readFailed: boolean;
}

function isRealDir(dirPath: string): boolean {
  try {
    const lst = fs.lstatSync(dirPath);
    return !lst.isSymbolicLink() && lst.isDirectory();
  } catch {
    return false;
  }
}

export const antigravityAdapter: ToolAdapter = {
  id: "antigravity",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const agyDir = path.join(opts.homeDir, ".gemini", "antigravity");
    const orcaAgySessions = path.join(opts.appDataDir, "orca", "agy-sessions");
    const seenMcp = new Set<string>();

    const mcpCfg = readJsonSafe<Record<string, unknown>>(path.join(agyDir, "mcp_config.json"));
    if (mcpCfg?.mcpServers && typeof mcpCfg.mcpServers === "object" && !Array.isArray(mcpCfg.mcpServers)) {
      for (const [name, cfg] of Object.entries(mcpCfg.mcpServers as Record<string, unknown>)) {
        if (seenMcp.has(name)) continue;
        if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
        const rec = cfg as Record<string, unknown>;
        if (rec.disabled === true || rec.enabled === false) continue;
        const hasEndpoint =
          (typeof rec.command === "string" && rec.command.trim().length > 0) ||
          (typeof rec.url === "string" && rec.url.trim().length > 0);
        if (!hasEndpoint) continue;
        seenMcp.add(name);
        signal.harness.mcpRegistrations += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    signal.harness.customSkills +=
      countNonEmptyEntries(path.join(opts.homeDir, ".agents", "skills"), { requireManifest: ["SKILL.md"] }) +
      countNonEmptyEntries(path.join(opts.homeDir, ".gemini", "config", "skills"), { requireManifest: ["SKILL.md"] });

    for (const projDir of opts.projectDirs) {
      signal.harness.customSkills += countNonEmptyEntries(path.join(projDir, ".agents", "skills"), {
        requireManifest: ["SKILL.md"],
      });
    }

    const candidatesByReal = new Map<string, { path: string; size: number; mtimeMs: number; ctimeMs: number }>();
    let directVisited = 0;
    let directTruncated = false;

    const addCandidate = (logFile: string) => {
      if (candidatesByReal.size >= MAX_DIRECT_CANDIDATES) {
        directTruncated = true;
        return;
      }
      try {
        const lst = fs.lstatSync(logFile);
        if (!lst.isFile() || lst.isSymbolicLink() || lst.mtimeMs < opts.cutoffMs) return;
        const real = fs.realpathSync(logFile);
        const key = process.platform === "win32" ? real.toLowerCase() : real;
        if (!candidatesByReal.has(key)) {
          candidatesByReal.set(key, { path: logFile, size: lst.size, mtimeMs: lst.mtimeMs, ctimeMs: lst.ctimeMs });
        }
      } catch {
        // Missing or unreadable transcript.
      }
    };

    const probeGeneratedLogs = (baseDir: string) => {
      const sysGen = path.join(baseDir, ".system_generated");
      if (!isRealDir(sysGen)) return;
      const logsDir = path.join(sysGen, "logs");
      if (!isRealDir(logsDir)) return;
      addCandidate(path.join(logsDir, "transcript.jsonl"));
    };

    if (fs.existsSync(orcaAgySessions) && isRealDir(orcaAgySessions)) {
      try {
        for (const sess of fs.readdirSync(orcaAgySessions, { withFileTypes: true })) {
          directVisited += 1;
          if (directVisited > MAX_DIRECT_VISITED) {
            directTruncated = true;
            break;
          }
          if (!sess.isDirectory() || sess.isSymbolicLink()) continue;
          const sessDir = path.join(orcaAgySessions, sess.name);
          probeGeneratedLogs(sessDir);
          const brainDir = path.join(sessDir, "brain");
          if (!isRealDir(brainDir)) continue;
          try {
            for (const conv of fs.readdirSync(brainDir, { withFileTypes: true })) {
              directVisited += 1;
              if (directVisited > MAX_DIRECT_VISITED) {
                directTruncated = true;
                break;
              }
              if (!conv.isDirectory() || conv.isSymbolicLink()) continue;
              probeGeneratedLogs(path.join(brainDir, conv.name));
            }
          } catch {
            signal.coverage.skippedUnreadable += 1;
          }
        }
      } catch {
        signal.coverage.skippedUnreadable += 1;
      }
    }

    // Also run bounded fallback walk and merge deduplicated by canonical realpath!
    const walked = await walkFilesSafeAsync(orcaAgySessions, {
      maxDepth: 6,
      maxFiles: 1000,
      maxVisitedEntries: 6_000,
      minMtimeMs: opts.cutoffMs,
      skipDirNames: new Set([
        "builtin",
        "mcp",
        "scratch",
        "artifacts",
        "tasks",
        "steps",
        "browser_recordings",
        "knowledge",
        "media",
        "code_tracker",
      ]),
      matchName: (_full, name) => name === "transcript.jsonl",
    });
    for (const f of walked.files) addCandidate(f.path);

    signal.coverage.truncated ||= directTruncated || walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    const allFiles = [...candidatesByReal.values()];
    const windowKey = makeWindowKey(opts.cutoffMs, opts.nowMs);
    const perFileResults: AgyCachedFile[] = [];

    const cacheEnabled = opts.cache?.isEnabled() === true;
    await runWithConcurrency(allFiles, opts.ioConcurrency ?? 6, async (entry) => {
      const fp = cacheEnabled ? ((await fingerprintFileHeadTail(entry.path, entry.size)) ?? "") : "";
      const cached = cacheEnabled
        ? opts.cache?.get<AgyCachedFile>(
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
      const seenCalls = new Set<string>();
      let lineSeq = 0;

      const fileData: AgyCachedFile = {
        activeDates: [],
        hasActivity: false,
        toolCalls: 0,
        usedPlan: false,
        usedSubagent: false,
        usedEdit: false,
        verifyAttemptedAfterLastEdit: false,
        tokenTurns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0 },
        spectrum: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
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
          lineSeq += 1;
          const tc = classifyTimestamp(rec.created_at ?? rec.timestamp, opts.nowMs);
          if (tc.kind === "future") {
            if (tc.rawMs !== null && (fileData.earliestFutureTsMs === null || tc.rawMs < fileData.earliestFutureTsMs)) {
              fileData.earliestFutureTsMs = tc.rawMs;
            }
            return;
          }
          if (tc.ms === null) {
            fileData.undatedRecords += 1;
            return;
          }
          const tsMs = tc.ms;
          if (tsMs < opts.cutoffMs || tsMs > opts.nowMs) return;
          if (fileData.latestIncludedTsMs === null || tsMs > fileData.latestIncludedTsMs) {
            fileData.latestIncludedTsMs = tsMs;
          }

          dates.add(new Date(tsMs).toISOString().slice(0, 10));

          const t = typeof rec.type === "string" ? rec.type.toUpperCase() : "";
          const hasStep = typeof rec.step_index === "number" && Number.isInteger(rec.step_index) && rec.step_index >= 0;
          const stepKey = hasStep ? `s:${rec.step_index}` : `l:${lineSeq}`;

          if (t === "PLANNER_RESPONSE") {
            fileData.hasActivity = true;
            if (typeof rec.model === "string") {
              fileData.tiers[classifyModelTier(rec.model)] += 1;
            }
            const inp = Number(rec.input_tokens) || 0;
            const cacheRead = Number(rec.cache_read_tokens) || 0;
            const out = Number(rec.output_tokens) || 0;
            if (inp + cacheRead > 0) {
              fileData.tokenTurns += 1;
              fileData.inputTokens += inp;
              fileData.cacheReadTokens += cacheRead;
              fileData.outputTokens += out;
            }

            if (Array.isArray(rec.tool_calls)) {
              rec.tool_calls.forEach((call, idx) => {
                if (!call || typeof call !== "object") return;
                const c = call as Record<string, unknown>;
                const name = typeof c.name === "string" ? c.name : "";
                if (!name) return;
                // Distinct key per line when step_index and call id are absent so records never collapse!
                const callKey = typeof c.id === "string" ? `id:${c.id}` : `${stepKey}:${idx}:${name}`;
                if (seenCalls.has(callKey)) return;
                seenCalls.add(callKey);
                fileData.toolCalls += 1;

                const lower = name.toLowerCase();
                if (/enter_plan_mode|exit_plan_mode/.test(lower)) {
                  fileData.usedPlan = true;
                  fileData.spectrum.designReview += 1;
                } else if (/invoke_subagent|swarm|workflow/.test(lower)) {
                  fileData.usedSubagent = true;
                  fileData.spectrum.designReview += 1;
                } else if (/edit_file|write_file/.test(lower)) {
                  fileData.usedEdit = true;
                  fileData.verifyAttemptedAfterLastEdit = false;
                  fileData.spectrum.feature += 1;
                } else if (/read_file|search_|list_/.test(lower)) {
                  fileData.spectrum.debug += 1;
                } else if (/run_command/.test(lower)) {
                  const args = (c.args && typeof c.args === "object"
                    ? (c.args as Record<string, unknown>)
                    : {}) as Record<string, unknown>;
                  const cmd = typeof args.CommandLine === "string" ? args.CommandLine : "";
                  const cat = classifyShellCommand(cmd);
                  if (cat === "test" || cat === "build" || cat === "lint") {
                    fileData.spectrum.testVerify += 1;
                    if (fileData.usedEdit) fileData.verifyAttemptedAfterLastEdit = true;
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
              });
            }
            return;
          }

          if (t.includes("TOOL") || t.includes("CALL")) {
            fileData.hasActivity = true;
            const callKey = `legacy:${stepKey}:${t}`;
            if (!seenCalls.has(callKey)) {
              seenCalls.add(callKey);
              fileData.toolCalls += 1;
              fileData.spectrum.unclassified += 1;
            }
          }
          if (t.includes("SUBAGENT") || t.includes("WORKFLOW")) {
            fileData.hasActivity = true;
            fileData.usedSubagent = true;
          }
        },
        { byteMatchers: BYTE_MATCHERS }
      );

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
          after.ctimeMs === entry.ctimeMs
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
    let sawSubagent = false;
    let sawTools = false;
    let sawPlan = false;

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
      if (f.toolCalls > 0) sawTools = true;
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
          signal.agentic.verifyUnknownOutcomeTasks += 1;
        }
      }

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
      signal.reasonCode = signal.coverage.truncated ? "partial_scan" : "ok";
      const totalTiers =
        signal.modelTiers.frontier +
        signal.modelTiers.balanced +
        signal.modelTiers.fast +
        signal.modelTiers.unknown;
      signal.modelTiers.unit = totalTiers > 0 ? "turn" : "none";
      addUnique(signal.modes, "workflows");
      if (sawSubagent) addUnique(signal.modes, "subagent");
      if (sawTools) addUnique(signal.modes, "tool_use");
      if (sawPlan) addUnique(signal.modes, "plan");
    } else if (fs.existsSync(agyDir) || signal.harness.mcpRegistrations > 0) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
