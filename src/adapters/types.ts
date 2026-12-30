import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { McpCategory, ModelTiers, ToolId } from "../schema.js";

export interface AdapterScanOptions {
  homeDir: string;
  appDataDir: string;
  localAppDataDir: string;
  cutoffMs: number;
  projectDirs: string[];
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
}

export interface SpectrumCounts {
  feature: number;
  debug: number;
  testVerify: number;
  refactor: number;
  designReview: number;
}

export interface HarnessSignal {
  instructionFiles: number;
  instructionTypes: string[];
  customSkills: number;
  mcpCategories: McpCategory[];
  mcpCount: number;
  hooks: number;
  plugins: number;
}

export interface ToolScanSignal {
  id: ToolId;
  name: string;
  kind: "CLI" | "IDE" | "IDE/CLI";
  detected: boolean;
  sessions: number;
  activeDates: Record<string, number>; // YYYY-MM-DD -> session count
  modes: string[];
  modelTiers: ModelTiers;
  tokenUsage: {
    available: boolean;
    inputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    outputTokens: number;
  };
  agentic: {
    tasks: number;
    totalToolCalls: number;
    planModeTasks: number;
    subagentTasks: number;
    editTasks: number;
    verifyAfterEditTasks: number;
    focusedSessions: number;
    totalSessionCountForFocus: number;
  };
  spectrum: SpectrumCounts;
  harness: HarnessSignal;
  note?: string;
}

export interface ToolAdapter {
  id: ToolId;
  name: string;
  kind: "CLI" | "IDE" | "IDE/CLI";
  scan(opts: AdapterScanOptions): Promise<ToolScanSignal>;
}

export function createEmptySignal(
  id: ToolId,
  name: string,
  kind: "CLI" | "IDE" | "IDE/CLI"
): ToolScanSignal {
  return {
    id,
    name,
    kind,
    detected: false,
    sessions: 0,
    activeDates: {},
    modes: [],
    modelTiers: { frontier: 0, balanced: 0, fast: 0 },
    tokenUsage: {
      available: false,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
    },
    agentic: {
      tasks: 0,
      totalToolCalls: 0,
      planModeTasks: 0,
      subagentTasks: 0,
      editTasks: 0,
      verifyAfterEditTasks: 0,
      focusedSessions: 0,
      totalSessionCountForFocus: 0,
    },
    spectrum: {
      feature: 0,
      debug: 0,
      testVerify: 0,
      refactor: 0,
      designReview: 0,
    },
    harness: {
      instructionFiles: 0,
      instructionTypes: [],
      customSkills: 0,
      mcpCategories: [],
      mcpCount: 0,
      hooks: 0,
      plugins: 0,
    },
  };
}

export function addActiveDate(signal: ToolScanSignal, rawTimestamp: unknown): string | null {
  if (rawTimestamp === null || rawTimestamp === undefined) return null;
  let ms: number;
  if (typeof rawTimestamp === "number") {
    ms = rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  } else if (typeof rawTimestamp === "string") {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isNaN(parsed)) return null;
    ms = parsed;
  } else {
    return null;
  }
  if (ms < Date.UTC(2020, 0, 1) || ms > Date.now() + 86_400_000) return null;
  const iso = new Date(ms).toISOString().slice(0, 10);
  signal.activeDates[iso] = (signal.activeDates[iso] ?? 0) + 1;
  return iso;
}

export function toDateBucket(rawTimestamp: unknown): string | null {
  if (rawTimestamp === null || rawTimestamp === undefined) return null;
  let ms: number;
  if (typeof rawTimestamp === "number") {
    ms = rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  } else if (typeof rawTimestamp === "string") {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isNaN(parsed)) return null;
    ms = parsed;
  } else {
    return null;
  }
  if (ms < Date.UTC(2020, 0, 1) || ms > Date.now() + 86_400_000) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

export function getIdeUserDir(opts: AdapterScanOptions, productFolder: string): string {
  if (opts.platform === "win32") {
    return path.join(opts.appDataDir, productFolder, "User");
  }
  if (opts.platform === "darwin") {
    return path.join(opts.homeDir, "Library", "Application Support", productFolder, "User");
  }
  const xdg = opts.env.XDG_CONFIG_HOME || path.join(opts.homeDir, ".config");
  return path.join(xdg, productFolder, "User");
}

export function readJsonSafe<T = Record<string, unknown>>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function countDirEntries(dirPath: string): number {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    return fs.readdirSync(dirPath).filter((name) => !name.startsWith(".")).length;
  } catch {
    return 0;
  }
}

export function walkFiles(
  rootDir: string,
  predicate: (fullPath: string, stat: fs.Stats) => boolean,
  maxDepth = 5,
  maxFiles = 2000
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;

  function visit(dir: string, depth: number): void {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        visit(fullPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          if (predicate(fullPath, stat)) {
            results.push(fullPath);
          }
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }

  visit(rootDir, 0);
  return results;
}

export async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let index = 0;
  const workers = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      const current = index++;
      await fn(items[current]);
    }
  });
  await Promise.all(workers);
}

const MAX_LINE_BYTES = 200_000;
const TIMESTAMP_RE = /"timestamp"\s*:\s*"(\d{4}-\d{2}-\d{2}T[^"]{5,30})"/;

export async function streamJsonl(
  filePath: string,
  onRecord: (record: Record<string, unknown>) => void,
  onOversizedLine?: (timestampHint: string | null) => void,
  lineFilter?: (line: string) => boolean
): Promise<void> {
  let stream: fs.ReadStream | null = null;
  try {
    stream = fs.createReadStream(filePath, { encoding: "utf8", highWaterMark: 256 * 1024 });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      if (lineFilter && !lineFilter(line)) continue;
      if (line.length > MAX_LINE_BYTES) {
        if (onOversizedLine) {
          const m = TIMESTAMP_RE.exec(line.slice(0, 2000));
          onOversizedLine(m ? m[1] : null);
        }
        continue;
      }
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          onRecord(parsed as Record<string, unknown>);
        }
      } catch {
        // Skip malformed JSONL lines safely.
      }
    }
  } catch {
    // Skip unreadable files.
  } finally {
    stream?.destroy();
  }
}

export function addUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

export function addMcpCategory(list: McpCategory[], category: McpCategory): void {
  if (!list.includes(category)) list.push(category);
}

export function getDefaultAppData(homeDir: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): string {
  if (platform === "win32") return env.APPDATA || path.join(homeDir, "AppData", "Roaming");
  if (platform === "darwin") return path.join(homeDir, "Library", "Application Support");
  return env.XDG_CONFIG_HOME || path.join(homeDir, ".config");
}

export function getDefaultLocalAppData(homeDir: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): string {
  if (platform === "win32") return env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
  if (platform === "darwin") return path.join(homeDir, "Library", "Application Support");
  return env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
}
