import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { categorizeMcpServer } from "../privacy.js";
import { parseClaudeFile, type ClaudeCachedFile } from "./claude-worker.js";
import {
  addMcpCategory,
  addUnique,
  countNonEmptyEntries,
  createEmptySignal,
  isNonEmptyRegularFile,
  readJsonSafe,
  runWithConcurrency,
  walkFilesSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
  type WalkFileEntry,
} from "./types.js";

const PARSER_VERSION = 2;

function extractMcpServers(obj: unknown, signal: ToolScanSignal, seenNames: Set<string>): void {
  if (!obj || typeof obj !== "object") return;
  const servers = (obj as Record<string, unknown>).mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return;
  for (const name of Object.keys(servers as Record<string, unknown>)) {
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    signal.harness.mcpRegistrations += 1;
    addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
  }
}

function resolveWorkerScript(): string | null {
  try {
    const selfDir = path.dirname(fileURLToPath(import.meta.url));
    const candidate = path.join(selfDir, "claude-worker.js");
    if (fs.existsSync(candidate)) return candidate;
  } catch {
    // Ignore resolution errors (e.g., running TypeScript sources directly in Vitest).
  }
  return null;
}

async function parseFilesWithWorkerPool(
  entries: WalkFileEntry[],
  nowMs: number,
  workerScript: string
): Promise<Map<string, ClaudeCachedFile>> {
  const cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : 4;
  const workerCount = Math.min(4, Math.max(2, cpuCount - 1), Math.ceil(entries.length / 8));
  const buckets: WalkFileEntry[][] = Array.from({ length: workerCount }, () => []);
  // Greedy largest-first bin assignment for balanced worker finish times!
  const sorted = [...entries].sort((a, b) => b.size - a.size);
  const bucketBytes = new Array<number>(workerCount).fill(0);
  for (const e of sorted) {
    let minIdx = 0;
    for (let i = 1; i < workerCount; i++) {
      if (bucketBytes[i] < bucketBytes[minIdx]) minIdx = i;
    }
    buckets[minIdx].push(e);
    bucketBytes[minIdx] += e.size;
  }

  const outMap = new Map<string, ClaudeCachedFile>();
  await Promise.all(
    buckets
      .filter((b) => b.length > 0)
      .map(
        (bucket) =>
          new Promise<void>((resolve, reject) => {
            const w = new Worker(workerScript, {
              workerData: { files: bucket.map((x) => x.path), nowMs },
            });
            w.once("message", (rows: Array<{ path: string; data: ClaudeCachedFile }>) => {
              for (const r of rows) outMap.set(r.path, r.data);
              w.terminate().catch(() => {});
              resolve();
            });
            w.once("error", (err) => {
              w.terminate().catch(() => {});
              reject(err);
            });
            w.once("exit", (code) => {
              if (code !== 0) reject(new Error(`Claude worker exited with ${code}`));
            });
          })
      )
  );
  return outMap;
}

export const claudeCodeAdapter: ToolAdapter = {
  id: "claude-code",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const claudeDir = path.join(opts.homeDir, ".claude");
    const projectsDir = path.join(claudeDir, "projects");
    const seenMcpNames = new Set<string>();
    const seenInstructionPaths = new Set<string>();

    const checkInstruction = (filePath: string) => {
      const norm = process.platform === "win32" ? filePath.toLowerCase() : filePath;
      if (seenInstructionPaths.has(norm)) return;
      if (isNonEmptyRegularFile(filePath)) {
        seenInstructionPaths.add(norm);
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "CLAUDE.md");
      }
    };

    checkInstruction(path.join(claudeDir, "CLAUDE.md"));
    signal.harness.customSkills += countNonEmptyEntries(path.join(claudeDir, "skills"), {
      requireManifest: ["SKILL.md"],
      allowedExtensions: [".md"],
    });

    const settings = readJsonSafe<Record<string, unknown>>(path.join(claudeDir, "settings.json"));
    if (settings) {
      if (settings.hooks && typeof settings.hooks === "object") {
        for (const v of Object.values(settings.hooks as Record<string, unknown>)) {
          if (Array.isArray(v) && v.length > 0) signal.harness.hooks += 1;
          else if (v && typeof v === "object" && Object.keys(v as Record<string, unknown>).length > 0) {
            signal.harness.hooks += 1;
          }
        }
      }
      if (settings.enabledPlugins && typeof settings.enabledPlugins === "object") {
        signal.harness.plugins += Object.values(settings.enabledPlugins as Record<string, unknown>).filter(
          (v) => v === true
        ).length;
      }
    }

    const globalClaudeJson = readJsonSafe<Record<string, unknown>>(path.join(opts.homeDir, ".claude.json"));
    if (globalClaudeJson) {
      extractMcpServers(globalClaudeJson, signal, seenMcpNames);
      if (globalClaudeJson.projects && typeof globalClaudeJson.projects === "object") {
        for (const projCfg of Object.values(globalClaudeJson.projects as Record<string, unknown>)) {
          extractMcpServers(projCfg, signal, seenMcpNames);
        }
      }
    }

    for (const projDir of opts.projectDirs) {
      checkInstruction(path.join(projDir, "CLAUDE.md"));
      const mcpJson = readJsonSafe<Record<string, unknown>>(path.join(projDir, ".mcp.json"));
      if (mcpJson) extractMcpServers(mcpJson, signal, seenMcpNames);
      signal.harness.customSkills += countNonEmptyEntries(path.join(projDir, ".claude", "skills"), {
        requireManifest: ["SKILL.md"],
        allowedExtensions: [".md"],
      });
      const projSettings = readJsonSafe<Record<string, unknown>>(path.join(projDir, ".claude", "settings.json"));
      if (projSettings?.hooks && typeof projSettings.hooks === "object") {
        for (const v of Object.values(projSettings.hooks as Record<string, unknown>)) {
          if (Array.isArray(v) && v.length > 0) signal.harness.hooks += 1;
        }
      }
    }

    const walked = walkFilesSafe(projectsDir, {
      maxDepth: 3,
      maxFiles: 1500,
      maxVisitedEntries: 15_000,
      minMtimeMs: opts.cutoffMs,
      matchName: (_full, name) => name.endsWith(".jsonl"),
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    if (walked.files.length === 0 && !fs.existsSync(claudeDir)) {
      return signal;
    }

    const perFileResults: ClaudeCachedFile[] = [];
    const uncached: WalkFileEntry[] = [];

    for (const entry of walked.files) {
      const cached = opts.cache?.get<ClaudeCachedFile>(this.id, PARSER_VERSION, entry.path, entry);
      if (cached) {
        perFileResults.push(cached);
      } else {
        uncached.push(entry);
      }
    }

    if (uncached.length > 0) {
      const workerScript = uncached.length >= 24 ? resolveWorkerScript() : null;
      if (workerScript) {
        try {
          const parsedMap = await parseFilesWithWorkerPool(uncached, opts.nowMs, workerScript);
          for (const entry of uncached) {
            const data = parsedMap.get(entry.path);
            if (!data) continue;
            opts.cache?.set(this.id, PARSER_VERSION, entry.path, entry, data);
            perFileResults.push(data);
          }
        } catch {
          // Graceful single-threaded fallback if worker creation is restricted.
          await runWithConcurrency(uncached, opts.ioConcurrency ?? 6, async (entry) => {
            const data = await parseClaudeFile(entry.path, opts.nowMs);
            opts.cache?.set(this.id, PARSER_VERSION, entry.path, entry, data);
            perFileResults.push(data);
          });
        }
      } else {
        await runWithConcurrency(uncached, opts.ioConcurrency ?? 6, async (entry) => {
          const data = await parseClaudeFile(entry.path, opts.nowMs);
          opts.cache?.set(this.id, PARSER_VERSION, entry.path, entry, data);
          perFileResults.push(data);
        });
      }
    }

    const cutoffIso = opts.cutoffMs > 0 ? new Date(opts.cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
    const endIso = new Date(opts.nowMs).toISOString().slice(0, 10);
    let hookEventsSeen = 0;
    const modeFlags = { agentic: false, plan: false, mcp: false, subagent: false };

    for (const f of perFileResults) {
      signal.coverage.skippedOversizedLines += f.oversizedLines;
      signal.coverage.undatedRecords += f.undatedRecords;
      if (f.readFailed) signal.coverage.skippedUnreadable += 1;
      hookEventsSeen += f.hookEvents;

      const inWindow =
        f.startDate !== null ? f.activeDates.some((d) => d >= cutoffIso && d <= endIso) : false;
      if (!inWindow) continue;

      if (f.modes.agentic) modeFlags.agentic = true;
      if (f.modes.plan) modeFlags.plan = true;
      if (f.modes.mcp) modeFlags.mcp = true;
      if (f.modes.subagent) modeFlags.subagent = true;

      for (const cat of f.mcpCategories) {
        addMcpCategory(signal.harness.mcpCategories, cat as ToolScanSignal["harness"]["mcpCategories"][number]);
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
        signal.tokenUsage.cacheCreationTokens += f.cacheCreationTokens;
        signal.tokenUsage.outputTokens += f.outputTokens;
      }

      signal.spectrum.feature += f.spectrum.feature;
      signal.spectrum.debug += f.spectrum.debug;
      signal.spectrum.testVerify += f.spectrum.testVerify;
      signal.spectrum.refactor += f.spectrum.refactor;
      signal.spectrum.designReview += f.spectrum.designReview;
      signal.spectrum.unclassified += f.spectrum.unclassified;
      signal.agentic.totalToolCalls += f.toolCalls;

      if (f.isSubagent) {
        signal.agentic.childSubagentRuns += 1;
        continue;
      }

      const sessionDate = f.activeDates.find((d) => d >= cutoffIso && d <= endIso) ?? null;
      if (!sessionDate) continue;

      signal.sessions += 1;
      signal.activeDates[sessionDate] = (signal.activeDates[sessionDate] ?? 0) + 1;

      if (f.toolCalls > 0 || f.assistantTurns > 0) {
        signal.agentic.tasks += 1;
        if (f.usedPlan) signal.agentic.planModeTasks += 1;
        if (f.usedSubagent) signal.agentic.subagentParentTasks += 1;
        if (f.usedEdit) {
          signal.agentic.editTasks += 1;
          if (f.verifyAttemptedAfterLastEdit) {
            signal.agentic.verifyAttemptedAfterLastEditTasks += 1;
            if (f.verifyPassedAfterLastEdit) signal.agentic.verifyPassedAfterLastEditTasks += 1;
            else if (f.verifyUnknownAfterLastEdit) signal.agentic.verifyUnknownOutcomeTasks += 1;
          }
        }
      }
    }

    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "direct";
      signal.reasonCode = signal.coverage.truncated ? "partial_scan" : "ok";
      signal.modelTiers.unit = "turn";
    } else if (
      signal.harness.instructionFiles > 0 ||
      signal.harness.customSkills > 0 ||
      signal.harness.hooks > 0 ||
      signal.harness.mcpRegistrations > 0 ||
      fs.existsSync(claudeDir)
    ) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    if (signal.harness.hooks === 0 && hookEventsSeen > 0) {
      signal.harness.hooks = 1;
    }

    if (modeFlags.agentic) addUnique(signal.modes, "agentic");
    if (modeFlags.plan) addUnique(signal.modes, "plan");
    if (modeFlags.mcp) addUnique(signal.modes, "mcp");
    if (modeFlags.subagent) addUnique(signal.modes, "subagent");

    return signal;
  },
};
