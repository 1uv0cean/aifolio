import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  classifyTimestamp,
  countNonEmptyEntries,
  createEmptySignal,
  isNonEmptyRegularFile,
  readJsonSafe,
  runWithConcurrency,
  streamJsonlBytes,
  walkFilesSafeAsync,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const geminiCliAdapter: ToolAdapter = {
  id: "gemini-cli",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const geminiHome = opts.env.GEMINI_CLI_HOME
      ? path.join(opts.env.GEMINI_CLI_HOME, ".gemini")
      : path.join(opts.homeDir, ".gemini");
    const tmpDir = path.join(geminiHome, "tmp");
    const seenMcp = new Set<string>();
    const seenInst = new Set<string>();

    const checkInst = (filePath: string) => {
      const norm = process.platform === "win32" ? filePath.toLowerCase() : filePath;
      if (seenInst.has(norm)) return;
      if (isNonEmptyRegularFile(filePath)) {
        seenInst.add(norm);
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "GEMINI.md");
      }
    };

    checkInst(path.join(geminiHome, "GEMINI.md"));
    signal.harness.customSkills += countNonEmptyEntries(path.join(geminiHome, "skills"), {
      requireManifest: ["SKILL.md"],
    });

    const settings = readJsonSafe<Record<string, unknown>>(path.join(geminiHome, "settings.json"));
    if (settings?.mcpServers && typeof settings.mcpServers === "object") {
      for (const name of Object.keys(settings.mcpServers as Record<string, unknown>)) {
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        signal.harness.mcpRegistrations += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    for (const projDir of opts.projectDirs) {
      checkInst(path.join(projDir, "GEMINI.md"));
    }

    const walked = await walkFilesSafeAsync(tmpDir, {
      maxDepth: 4,
      maxFiles: 1000,
      maxVisitedEntries: 12_000,
      minMtimeMs: opts.cutoffMs,
      matchName: (full, name) =>
        full.includes(`${path.sep}chats${path.sep}`) && (name.endsWith(".json") || name.endsWith(".jsonl")),
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    const cutoffIso = opts.cutoffMs > 0 ? new Date(opts.cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
    const endIso = new Date(opts.nowMs).toISOString().slice(0, 10);
    let sawTools = false;

    await runWithConcurrency(walked.files, opts.ioConcurrency ?? 6, async (entry) => {
      const dates = new Set<string>();
      let toolCalls = 0;
      let hasMsgs = false;
      const tiers = { frontier: 0, balanced: 0, fast: 0, unknown: 0 };

      if (entry.path.endsWith(".jsonl")) {
        const stats = await streamJsonlBytes(entry.path, (rec) => {
          const tc = classifyTimestamp(rec.timestamp ?? rec.startTime ?? rec.lastUpdated, opts.nowMs);
          if (tc.kind === "future") return;
          if (tc.ms === null) {
            signal.coverage.undatedRecords += 1;
            return;
          }
          const tsMs = tc.ms;
          if (tsMs < opts.cutoffMs || tsMs > opts.nowMs) return;
          dates.add(new Date(tsMs).toISOString().slice(0, 10));
          hasMsgs = true;
          if (typeof rec.model === "string") tiers[classifyModelTier(rec.model)] += 1;
          if (Array.isArray(rec.toolCalls)) {
            toolCalls += rec.toolCalls.length;
            sawTools = true;
          }
        });
        signal.coverage.skippedOversizedLines += stats.oversizedLines;
        if (stats.readFailed) signal.coverage.skippedUnreadable += 1;
      } else {
        const data = readJsonSafe<Record<string, unknown>>(entry.path);
        if (!data) {
          signal.coverage.skippedUnreadable += 1;
          return;
        }
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          for (const msg of data.messages) {
            if (!msg || typeof msg !== "object") continue;
            const m = msg as Record<string, unknown>;
            const tc = classifyTimestamp(m.timestamp, opts.nowMs);
            if (tc.kind === "future") continue;
            if (tc.ms === null) {
              signal.coverage.undatedRecords += 1;
              continue;
            }
            const md = tc.ms;
            if (md < opts.cutoffMs || md > opts.nowMs) continue;
            hasMsgs = true;
            dates.add(new Date(md).toISOString().slice(0, 10));
            if (typeof m.model === "string") tiers[classifyModelTier(m.model)] += 1;
            if (Array.isArray(m.toolCalls)) {
              toolCalls += m.toolCalls.length;
              sawTools = true;
            }
          }
        }
      }

      if (!hasMsgs) return;
      const sessionDate = [...dates].sort().find((d) => d >= cutoffIso && d <= endIso) ?? null;
      if (!sessionDate) return;

      signal.sessions += 1;
      signal.activeDates[sessionDate] = (signal.activeDates[sessionDate] ?? 0) + 1;
      signal.agentic.tasks += 1;
      signal.agentic.totalToolCalls += toolCalls;
      signal.modelTiers.frontier += tiers.frontier;
      signal.modelTiers.balanced += tiers.balanced;
      signal.modelTiers.fast += tiers.fast;
      signal.modelTiers.unknown += tiers.unknown;
      signal.spectrum.unclassified += Math.max(0, toolCalls);
    });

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
      addUnique(signal.modes, "search_cli");
      if (sawTools) addUnique(signal.modes, "tool_use");
    } else if (
      signal.harness.instructionFiles > 0 ||
      signal.harness.customSkills > 0 ||
      signal.harness.mcpRegistrations > 0 ||
      fs.existsSync(tmpDir)
    ) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
