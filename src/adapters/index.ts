import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ScanCache } from "../scan-cache.js";
import type { WindowOption } from "../schema.js";
import { antigravityAdapter } from "./antigravity.js";
import { claudeCodeAdapter } from "./claude-code.js";
import { codexAdapter } from "./codex.js";
import { copilotAdapter } from "./copilot.js";
import { cursorAdapter } from "./cursor.js";
import { geminiCliAdapter } from "./gemini-cli.js";
import { opencodeAdapter } from "./opencode.js";
import {
  getDefaultAppData,
  getDefaultLocalAppData,
  isUncPath,
  readJsonSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";
import { windsurfAdapter } from "./windsurf.js";

export const ALL_ADAPTERS: ToolAdapter[] = [
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
  geminiCliAdapter,
  antigravityAdapter,
  opencodeAdapter,
  copilotAdapter,
  windsurfAdapter,
];

export const MAX_PROJECT_DIRS = 30;

export function windowToCutoffMs(windowOpt: WindowOption, nowMs = Date.now()): number {
  switch (windowOpt) {
    case "90d":
      return nowMs - 89 * 86_400_000;
    case "180d":
      return nowMs - 179 * 86_400_000;
    case "365d":
      return nowMs - 364 * 86_400_000;
    case "all":
      return 0;
  }
}

export function windowToStartMs(windowOpt: WindowOption, nowMs = Date.now()): number {
  const todayUtc = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate()
  );
  if (windowOpt === "90d") return todayUtc - 89 * 86_400_000;
  if (windowOpt === "180d") return todayUtc - 179 * 86_400_000;
  if (windowOpt === "365d") return todayUtc - 364 * 86_400_000;
  return todayUtc - 365 * 86_400_000;
}

/**
 * In-memory discovery of existing local project directories solely to check
 * nonempty repo-level harness files. Paths are NEVER persisted or exported.
 */
function discoverLocalProjectDirs(
  homeDir: string,
  cwd?: string
): { dirs: string[]; capped: boolean } {
  const seen = new Set<string>();
  const dirs: string[] = [];
  let capped = false;

  const addIfDir = (p: unknown) => {
    if (typeof p !== "string" || !p || isUncPath(p)) return;
    try {
      const lst = fs.lstatSync(p);
      if (lst.isSymbolicLink() || !lst.isDirectory()) return;
      const real = fs.realpathSync(p);
      const norm = process.platform === "win32" ? real.toLowerCase() : real;
      if (seen.has(norm)) return;
      if (dirs.length >= MAX_PROJECT_DIRS) {
        capped = true;
        return;
      }
      seen.add(norm);
      dirs.push(real);
    } catch {
      // Ignore missing or inaccessible dirs.
    }
  };

  addIfDir(cwd);

  const claudeJson = readJsonSafe<Record<string, unknown>>(path.join(homeDir, ".claude.json"));
  if (claudeJson?.projects && typeof claudeJson.projects === "object") {
    for (const key of Object.keys(claudeJson.projects as Record<string, unknown>)) {
      addIfDir(key);
      if (dirs.length >= MAX_PROJECT_DIRS) {
        capped = true;
        break;
      }
    }
  }

  if (dirs.length < MAX_PROJECT_DIRS) {
    const geminiProjects = readJsonSafe<Record<string, unknown>>(path.join(homeDir, ".gemini", "projects.json"));
    if (geminiProjects?.projects && typeof geminiProjects.projects === "object") {
      for (const key of Object.keys(geminiProjects.projects as Record<string, unknown>)) {
        addIfDir(key);
        if (dirs.length >= MAX_PROJECT_DIRS) {
          capped = true;
          break;
        }
      }
    }
  }

  return { dirs, capped };
}

export interface BuildScanOptionsOverrides extends Partial<AdapterScanOptions> {
  cwd?: string;
  useCache?: boolean;
}

export function buildDefaultScanOptions(
  windowOpt: WindowOption,
  overrides?: BuildScanOptionsOverrides
): AdapterScanOptions & { projectDirsCapped: boolean } {
  const homeDir = overrides?.homeDir ?? os.homedir();
  const platform = overrides?.platform ?? process.platform;
  const env = overrides?.env ?? (process.env as Record<string, string | undefined>);
  const nowMs = overrides?.nowMs ?? Date.now();
  const appDataDir = overrides?.appDataDir ?? getDefaultAppData(homeDir, platform, env);
  const localAppDataDir = overrides?.localAppDataDir ?? getDefaultLocalAppData(homeDir, platform, env);
  const cutoffMs = overrides?.cutoffMs ?? windowToStartMs(windowOpt, nowMs);
  const discovered = overrides?.projectDirs
    ? { dirs: overrides.projectDirs, capped: false }
    : discoverLocalProjectDirs(homeDir, overrides?.cwd);
  const cache = overrides?.cache ?? new ScanCache({ homeDir, enabled: overrides?.useCache !== false });

  return {
    homeDir,
    appDataDir,
    localAppDataDir,
    cutoffMs,
    nowMs,
    projectDirs: discovered.dirs,
    projectDirsCapped: discovered.capped,
    platform,
    env,
    cache,
    ioConcurrency: overrides?.ioConcurrency ?? 6,
  };
}

export async function runAllAdapters(opts: AdapterScanOptions): Promise<ToolScanSignal[]> {
  const results = await Promise.all(
    ALL_ADAPTERS.map(async (adapter) => {
      try {
        return await adapter.scan(opts);
      } catch {
        const empty = (await import("./types.js")).createEmptySignal(adapter.id);
        empty.detected = false;
        empty.reasonCode = "partial_scan";
        empty.coverage.skippedUnreadable = 1;
        return empty;
      }
    })
  );
  opts.cache?.flush();
  return results;
}
