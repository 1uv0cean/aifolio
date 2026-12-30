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
  fingerprintFileHeadTail,
  isNonEmptyRegularFile,
  makeWindowKey,
  readJsonSafe,
  runWithConcurrency,
  statRegularFile,
  walkFilesSafeAsync,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
  type WalkFileEntry,
} from "./types.js";

const PARSER_VERSION = 5;
const SKIP_DIRS = new Set(["tool-results", "memory", "tasks", "session-env", "file-history"]);

function hasValidHookEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object") return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.command === "string" && e.command.trim().length > 0) return true;
  if (Array.isArray(e.hooks)) {
    return e.hooks.some((h) => {
      if (!h || typeof h !== "object") return false;
      const cmd = (h as Record<string, unknown>).command;
      return typeof cmd === "string" && cmd.trim().length > 0;
    });
  }
  return false;
}

function countValidHooks(hooksObj: unknown): number {
  if (!hooksObj || typeof hooksObj !== "object" || Array.isArray(hooksObj)) return 0;
  let total = 0;
  for (const val of Object.values(hooksObj as Record<string, unknown>)) {
    if (Array.isArray(val) && val.some(hasValidHookEntry)) total += 1;
    else if (hasValidHookEntry(val)) total += 1;
  }
  return total;
}

function extractMcpServers(obj: unknown, signal: ToolScanSignal, seenNames: Set<string>): void {
  if (!obj || typeof obj !== "object") return;
  const servers = (obj as Record<string, unknown>).mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return;
  for (const [name, cfg] of Object.entries(servers as Record<string, unknown>)) {
    if (seenNames.has(name)) continue;
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
    const rec = cfg as Record<string, unknown>;
    if (rec.disabled === true || rec.enabled === false) continue;
    const hasEndpoint =
      (typeof rec.command === "string" && rec.command.trim().length > 0) ||
      (typeof rec.url === "string" && rec.url.trim().length > 0);
    if (!hasEndpoint) continue;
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
  cutoffMs: number,
  nowMs: number,
  workerScript: string
): Promise<Map<string, ClaudeCachedFile>> {
  const cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : 4;
  const workerCount = Math.min(3, Math.max(1, cpuCount - 1), Math.ceil(entries.length / 8));
  const buckets: WalkFileEntry[][] = Array.from({ length: workerCount }, () => []);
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
  const workers: Worker[] = [];
  const activeBuckets = buckets.filter((b) => b.length > 0);

  try {
    await Promise.all(
      activeBuckets.map(
        (bucket) =>
          new Promise<void>((resolve, reject) => {
            let settled = false;
            const w = new Worker(workerScript, {
              workerData: { files: bucket.map((x) => x.path), cutoffMs, nowMs },
              resourceLimits: { maxOldGenerationSizeMb: 44, maxYoungGenerationSizeMb: 12 },
            });
            workers.push(w);
            const timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                reject(new Error("Claude worker timed out"));
              }
            }, 30_000);
            timer.unref?.();

            w.once("message", (rows: Array<{ path: string; data: ClaudeCachedFile }>) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              for (const r of rows) outMap.set(r.path, r.data);
              resolve();
            });
            w.once("error", (err) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              reject(err);
            });
            w.once("exit", (code) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              reject(new Error(`Claude worker exited (${code}) without sending results`));
            });
          })
      )
    );
  } finally {
    await Promise.allSettled(workers.map((w) => w.terminate()));
  }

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
      signal.harness.hooks += countValidHooks(settings.hooks);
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
      if (projSettings) {
        signal.harness.hooks += countValidHooks(projSettings.hooks);
      }
    }

    const walked = await walkFilesSafeAsync(projectsDir, {
      maxDepth: 3,
      maxFiles: 1500,
      maxVisitedEntries: 15_000,
      minMtimeMs: opts.cutoffMs,
      skipDirNames: SKIP_DIRS,
      matchName: (_full, name) => name.endsWith(".jsonl"),
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    if (walked.files.length === 0 && !fs.existsSync(claudeDir)) {
      return signal;
    }

    const windowKey = makeWindowKey(opts.cutoffMs, opts.nowMs);
    const perFileResults: ClaudeCachedFile[] = [];
    const uncached: Array<WalkFileEntry & { fp: string }> = [];
    const fpByPath = new Map<string, string>();

    const cacheEnabled = opts.cache?.isEnabled() === true;
    if (cacheEnabled) {
      await runWithConcurrency(walked.files, 16, async (entry) => {
        const fp = (await fingerprintFileHeadTail(entry.path, entry.size)) ?? "";
        fpByPath.set(entry.path, fp);
      });
    }

    for (const entry of walked.files) {
      const fp = fpByPath.get(entry.path) ?? "";
      const cached = cacheEnabled
        ? opts.cache?.get<ClaudeCachedFile>(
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
      } else {
        uncached.push({ ...entry, fp });
      }
    }

    const cacheIfStable = (entry: WalkFileEntry & { fp: string }, data: ClaudeCachedFile) => {
      if (data.readFailed || !entry.fp) return;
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
          { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: after.ctimeMs, fp: entry.fp },
          data,
          windowKey,
          data.earliestFutureTsMs,
          data.latestIncludedTsMs
        );
      }
    };

    if (uncached.length > 0) {
      const cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : 2;
      const workerScript = uncached.length >= 24 && cpuCount >= 2 ? resolveWorkerScript() : null;
      const missing: Array<WalkFileEntry & { fp: string }> = [];
      if (workerScript) {
        try {
          const parsedMap = await parseFilesWithWorkerPool(uncached, opts.cutoffMs, opts.nowMs, workerScript);
          for (const entry of uncached) {
            const data = parsedMap.get(entry.path);
            if (data) {
              cacheIfStable(entry, data);
              perFileResults.push(data);
            } else {
              missing.push(entry);
            }
          }
        } catch {
          missing.push(...uncached);
        }
      } else {
        missing.push(...uncached);
      }

      if (missing.length > 0) {
        await runWithConcurrency(missing, opts.ioConcurrency ?? 6, async (entry) => {
          const data = await parseClaudeFile(entry.path, opts.cutoffMs, opts.nowMs);
          cacheIfStable(entry, data);
          perFileResults.push(data);
        });
      }
    }

    const cutoffIso = opts.cutoffMs > 0 ? new Date(opts.cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
    const endIso = new Date(opts.nowMs).toISOString().slice(0, 10);
    const modeFlags = { agentic: false, plan: false, mcp: false, subagent: false };

    for (const f of perFileResults) {
      signal.coverage.skippedOversizedLines += f.oversizedLines;
      signal.coverage.undatedRecords += f.undatedRecords;
      signal.coverage.skippedUnreadable += f.parseErrors;
      if (f.readFailed) signal.coverage.skippedUnreadable += 1;

      const inWindow =
        f.startDate !== null ? f.activeDates.some((d) => d >= cutoffIso && d <= endIso) : false;
      if (!inWindow) continue;

      if (f.isSubagent) {
        signal.agentic.childSubagentRuns += 1;
        if (f.modes.subagent) modeFlags.subagent = true;
        continue;
      }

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
      const totalTiers =
        signal.modelTiers.frontier +
        signal.modelTiers.balanced +
        signal.modelTiers.fast +
        signal.modelTiers.unknown;
      signal.modelTiers.unit = totalTiers > 0 ? "turn" : "none";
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

    if (modeFlags.agentic) addUnique(signal.modes, "agentic");
    if (modeFlags.plan) addUnique(signal.modes, "plan");
    if (modeFlags.mcp) addUnique(signal.modes, "mcp");
    if (modeFlags.subagent) addUnique(signal.modes, "subagent");

    return signal;
  },
};
