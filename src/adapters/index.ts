import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

export function windowToCutoffMs(windowOpt: WindowOption, nowMs = Date.now()): number {
  switch (windowOpt) {
    case "90d":
      return nowMs - 90 * 86_400_000;
    case "180d":
      return nowMs - 180 * 86_400_000;
    case "365d":
      return nowMs - 365 * 86_400_000;
    case "all":
      return 0;
  }
}

/**
 * In-memory discovery of existing local project directories solely to count
 * repo-level harness files (CLAUDE.md, AGENTS.md, .cursor/rules, etc.).
 * Paths are NEVER persisted or included in the output payload.
 */
function discoverLocalProjectDirs(homeDir: string, cwd?: string): string[] {
  const dirs = new Set<string>();
  const addIfDir = (p: unknown) => {
    if (typeof p !== "string" || !p) return;
    try {
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        dirs.add(path.resolve(p));
      }
    } catch {
      // Ignore invalid or inaccessible paths.
    }
  };

  addIfDir(cwd);

  // Sample project keys from ~/.claude.json (existence check only).
  const claudeJson = readJsonSafe<Record<string, unknown>>(path.join(homeDir, ".claude.json"));
  if (claudeJson?.projects && typeof claudeJson.projects === "object") {
    for (const key of Object.keys(claudeJson.projects as Record<string, unknown>)) {
      if (dirs.size >= 30) break;
      addIfDir(key);
    }
  }

  // Sample project paths from ~/.gemini/projects.json if present.
  const geminiProjects = readJsonSafe<Record<string, unknown>>(
    path.join(homeDir, ".gemini", "projects.json")
  );
  if (geminiProjects?.projects && typeof geminiProjects.projects === "object") {
    for (const key of Object.keys(geminiProjects.projects as Record<string, unknown>)) {
      if (dirs.size >= 30) break;
      addIfDir(key);
    }
  }

  return [...dirs];
}

export function buildDefaultScanOptions(
  windowOpt: WindowOption,
  overrides?: Partial<AdapterScanOptions> & { cwd?: string }
): AdapterScanOptions {
  const homeDir = overrides?.homeDir ?? os.homedir();
  const platform = overrides?.platform ?? process.platform;
  const env = overrides?.env ?? (process.env as Record<string, string | undefined>);
  const appDataDir = overrides?.appDataDir ?? getDefaultAppData(homeDir, platform, env);
  const localAppDataDir =
    overrides?.localAppDataDir ?? getDefaultLocalAppData(homeDir, platform, env);
  const cutoffMs = overrides?.cutoffMs ?? windowToCutoffMs(windowOpt);
  const projectDirs = overrides?.projectDirs ?? discoverLocalProjectDirs(homeDir, overrides?.cwd);

  return {
    homeDir,
    appDataDir,
    localAppDataDir,
    cutoffMs,
    projectDirs,
    platform,
    env,
  };
}

export async function runAllAdapters(opts: AdapterScanOptions): Promise<ToolScanSignal[]> {
  return Promise.all(ALL_ADAPTERS.map((adapter) => adapter.scan(opts)));
}
