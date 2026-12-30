import fs from "node:fs";
import path from "node:path";
import type { ScanCache } from "../scan-cache.js";
import type { McpCategory, ModelTiers, TelemetryLevel, ToolId, ToolMode, ToolReasonCode, InstructionType } from "../schema.js";

export interface AdapterScanOptions {
  homeDir: string;
  appDataDir: string;
  localAppDataDir: string;
  cutoffMs: number;
  nowMs: number;
  projectDirs: string[];
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  cache?: ScanCache;
  ioConcurrency?: number;
}

export interface SpectrumCounts {
  feature: number;
  debug: number;
  testVerify: number;
  refactor: number;
  designReview: number;
  unclassified: number;
}

export interface HarnessSignal {
  instructionFiles: number;
  instructionTypes: InstructionType[];
  customSkills: number;
  mcpCategories: McpCategory[];
  mcpRegistrations: number;
  hooks: number;
  plugins: number;
}

export interface AdapterCoverage {
  truncated: boolean;
  skippedUnreadable: number;
  skippedSymlinks: number;
  skippedOversizedLines: number;
  skippedArchives: number;
  undatedRecords: number;
}

export interface ToolScanSignal {
  id: ToolId;
  telemetryLevel: TelemetryLevel;
  detected: boolean;
  reasonCode: ToolReasonCode;
  sessions: number;
  activeDates: Record<string, number>;
  modes: ToolMode[];
  modelTiers: ModelTiers;
  tokenUsage: {
    available: boolean;
    turns: number;
    inputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    outputTokens: number;
  };
  agentic: {
    tasks: number;
    totalToolCalls: number;
    planModeTasks: number;
    subagentParentTasks: number;
    childSubagentRuns: number;
    editTasks: number;
    verifyAttemptedAfterLastEditTasks: number;
    verifyPassedAfterLastEditTasks: number;
    verifyUnknownOutcomeTasks: number;
  };
  spectrum: SpectrumCounts;
  harness: HarnessSignal;
  coverage: AdapterCoverage;
}

export interface ToolAdapter {
  id: ToolId;
  scan(opts: AdapterScanOptions): Promise<ToolScanSignal>;
}

export function createEmptySignal(id: ToolId): ToolScanSignal {
  return {
    id,
    telemetryLevel: "absent",
    detected: false,
    reasonCode: "not_installed",
    sessions: 0,
    activeDates: {},
    modes: [],
    modelTiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" },
    tokenUsage: {
      available: false,
      turns: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
    },
    agentic: {
      tasks: 0,
      totalToolCalls: 0,
      planModeTasks: 0,
      subagentParentTasks: 0,
      childSubagentRuns: 0,
      editTasks: 0,
      verifyAttemptedAfterLastEditTasks: 0,
      verifyPassedAfterLastEditTasks: 0,
      verifyUnknownOutcomeTasks: 0,
    },
    spectrum: {
      feature: 0,
      debug: 0,
      testVerify: 0,
      refactor: 0,
      designReview: 0,
      unclassified: 0,
    },
    harness: {
      instructionFiles: 0,
      instructionTypes: [],
      customSkills: 0,
      mcpCategories: [],
      mcpRegistrations: 0,
      hooks: 0,
      plugins: 0,
    },
    coverage: {
      truncated: false,
      skippedUnreadable: 0,
      skippedSymlinks: 0,
      skippedOversizedLines: 0,
      skippedArchives: 0,
      undatedRecords: 0,
    },
  };
}

export function toDateBucket(rawTimestamp: unknown, nowMs = Date.now()): string | null {
  if (rawTimestamp === null || rawTimestamp === undefined) return null;
  let ms: number;
  if (typeof rawTimestamp === "number") {
    if (!Number.isFinite(rawTimestamp)) return null;
    ms = rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  } else if (typeof rawTimestamp === "string") {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isNaN(parsed)) return null;
    ms = parsed;
  } else {
    return null;
  }
  if (ms < Date.UTC(2020, 0, 1) || ms > nowMs + 86_400_000) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

export function getTimestampMs(rawTimestamp: unknown, nowMs = Date.now()): number | null {
  if (rawTimestamp === null || rawTimestamp === undefined) return null;
  let ms: number;
  if (typeof rawTimestamp === "number") {
    if (!Number.isFinite(rawTimestamp)) return null;
    ms = rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  } else if (typeof rawTimestamp === "string") {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isNaN(parsed)) return null;
    ms = parsed;
  } else {
    return null;
  }
  if (ms < Date.UTC(2020, 0, 1) || ms > nowMs + 86_400_000) return null;
  return ms;
}

export function isUncPath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//");
}

function isInsideRoot(candidateReal: string, rootReal: string): boolean {
  const normCand = process.platform === "win32" ? candidateReal.toLowerCase() : candidateReal;
  const normRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const sep = path.sep;
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normCand === normRoot || normCand.startsWith(rootWithSep);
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
    if (isUncPath(filePath)) return null;
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 8 * 1024 * 1024) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function isNonEmptyRegularFile(filePath: string): boolean {
  try {
    if (isUncPath(filePath)) return false;
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size === 0) return false;
    const readLen = Math.min(lst.size, 4096);
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(readLen);
      const n = fs.readSync(fd, buf, 0, readLen, 0);
      return buf.subarray(0, n).toString("utf8").trim().length > 0;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function countNonEmptyEntries(
  dirPath: string,
  opts: { requireManifest?: string[]; allowedExtensions?: string[] } = {}
): number {
  try {
    if (isUncPath(dirPath) || !fs.existsSync(dirPath)) return 0;
    const lstRoot = fs.lstatSync(dirPath);
    if (lstRoot.isSymbolicLink() || !lstRoot.isDirectory()) return 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        if (opts.allowedExtensions && !opts.allowedExtensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
          continue;
        }
        if (isNonEmptyRegularFile(full)) count += 1;
      } else if (entry.isDirectory() && opts.requireManifest) {
        if (opts.requireManifest.some((m) => isNonEmptyRegularFile(path.join(full, m)))) {
          count += 1;
        }
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export interface WalkFileEntry {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface WalkFilesOptions {
  maxDepth?: number;
  maxFiles?: number;
  maxVisitedEntries?: number;
  minMtimeMs?: number;
  skipDirNames?: ReadonlySet<string>;
  matchName: (fullPath: string, name: string) => boolean;
}

export interface WalkFilesResult {
  files: WalkFileEntry[];
  truncated: boolean;
  skippedUnreadable: number;
  skippedSymlinks: number;
}

/**
 * Bounded, symlink-safe filesystem traversal:
 * - Matches file names BEFORE calling lstatSync (cuts unnecessary Windows syscalls).
 * - Rejects symlinks / reparse-point escapes outside the canonical root.
 * - Sorts newest-first when capped so busy devs never suffer stale-only truncation.
 */
export function walkFilesSafe(rootDir: string, opts: WalkFilesOptions): WalkFilesResult {
  const result: WalkFilesResult = {
    files: [],
    truncated: false,
    skippedUnreadable: 0,
    skippedSymlinks: 0,
  };
  if (!rootDir || isUncPath(rootDir) || !fs.existsSync(rootDir)) return result;

  let rootReal: string;
  try {
    const lst = fs.lstatSync(rootDir);
    if (lst.isSymbolicLink()) {
      result.skippedSymlinks += 1;
      return result;
    }
    if (!lst.isDirectory()) return result;
    rootReal = fs.realpathSync(rootDir);
  } catch {
    result.skippedUnreadable += 1;
    return result;
  }

  const maxDepth = opts.maxDepth ?? 5;
  const maxFiles = opts.maxFiles ?? 1500;
  const maxVisited = opts.maxVisitedEntries ?? 12_000;
  const minMtimeMs = opts.minMtimeMs ?? 0;
  let visited = 0;

  function visit(dir: string, depth: number, dirVerifiedReal: boolean): void {
    if (depth > maxDepth || visited >= maxVisited) {
      if (visited >= maxVisited) result.truncated = true;
      return;
    }
    if (!dirVerifiedReal) {
      try {
        const dirReal = fs.realpathSync(dir);
        if (!isInsideRoot(dirReal, rootReal)) {
          result.skippedSymlinks += 1;
          return;
        }
      } catch {
        result.skippedUnreadable += 1;
        return;
      }
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      result.skippedUnreadable += 1;
      return;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > maxVisited) {
        result.truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) {
        result.skippedSymlinks += 1;
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        if (opts.skipDirNames && opts.skipDirNames.has(entry.name)) continue;
        visit(fullPath, depth + 1, false);
      } else if (entry.isFile()) {
        if (!opts.matchName(fullPath, entry.name)) continue;
        try {
          const lst = fs.lstatSync(fullPath);
          if (lst.isSymbolicLink()) {
            result.skippedSymlinks += 1;
            continue;
          }
          if (lst.mtimeMs < minMtimeMs) continue;
          result.files.push({ path: fullPath, size: lst.size, mtimeMs: lst.mtimeMs });
        } catch {
          result.skippedUnreadable += 1;
        }
      }
    }
  }

  visit(rootDir, 0, true);

  if (result.files.length > maxFiles) {
    result.files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    result.files = result.files.slice(0, maxFiles);
    result.truncated = true;
  }

  return result;
}

export async function runWithConcurrency<T>(
  items: readonly T[],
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

const DEFAULT_MAX_LINE_BYTES = 200_000;
const CHUNK_BYTES = 512 * 1024;
const LF = 0x0a;
const CR = 0x0d;

export interface StreamJsonlStats {
  oversizedLines: number;
  parseErrors: number;
  readFailed: boolean;
}

function bufferMatchesAny(buf: Buffer, matchers: readonly Buffer[]): boolean {
  for (let i = 0; i < matchers.length; i++) {
    if (buf.indexOf(matchers[i]) !== -1) return true;
  }
  return false;
}

/**
 * Byte-first streaming JSONL reader:
 * - Splits on raw 0x0A byte using reusable 512 KiB Buffer (no readline string churn).
 * - Checks exact Buffer markers BEFORE UTF-8 decoding and JSON.parse().
 * - Drains oversized lines (> maxLineBytes) without materializing huge strings.
 * - Handles CRLF, chunk boundaries, final unterminated lines, and multi-byte UTF-8.
 */
export async function streamJsonlBytes(
  filePath: string,
  onRecord: (record: Record<string, unknown>) => void,
  opts: {
    byteMatchers?: readonly Buffer[];
    maxLineBytes?: number;
  } = {}
): Promise<StreamJsonlStats> {
  const maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const byteMatchers = opts.byteMatchers;
  const stats: StreamJsonlStats = { oversizedLines: 0, parseErrors: 0, readFailed: false };

  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    let carry: Buffer | null = null;
    let drainingOversized = false;

    const processCompleteLine = (lineBuf: Buffer) => {
      const len = lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === CR ? lineBuf.length - 1 : lineBuf.length;
      if (len === 0) return;
      const trimmed = len === lineBuf.length ? lineBuf : lineBuf.subarray(0, len);
      if (byteMatchers && byteMatchers.length > 0 && !bufferMatchesAny(trimmed, byteMatchers)) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed.toString("utf8"));
      } catch {
        stats.parseErrors += 1;
        return;
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        onRecord(parsed as Record<string, unknown>);
      }
    };

    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK_BYTES, null);
      if (bytesRead === 0) break;

      let pos = 0;
      while (pos < bytesRead) {
        const nl = chunk.indexOf(LF, pos);
        if (drainingOversized) {
          if (nl === -1) {
            pos = bytesRead;
            break;
          }
          drainingOversized = false;
          pos = nl + 1;
          continue;
        }

        if (nl === -1 || nl >= bytesRead) {
          const tailLen = bytesRead - pos;
          const totalLen = (carry ? carry.length : 0) + tailLen;
          if (totalLen > maxLineBytes) {
            stats.oversizedLines += 1;
            carry = null;
            drainingOversized = true;
          } else if (carry) {
            carry = Buffer.concat([carry, chunk.subarray(pos, bytesRead)]);
          } else {
            carry = Buffer.from(chunk.subarray(pos, bytesRead));
          }
          pos = bytesRead;
          break;
        }

        const segLen = nl - pos;
        if (carry) {
          const totalLen = carry.length + segLen;
          if (totalLen > maxLineBytes) {
            stats.oversizedLines += 1;
            carry = null;
          } else {
            const combined = segLen > 0 ? Buffer.concat([carry, chunk.subarray(pos, nl)]) : carry;
            carry = null;
            processCompleteLine(combined);
          }
        } else if (segLen > maxLineBytes) {
          stats.oversizedLines += 1;
        } else if (segLen > 0) {
          processCompleteLine(chunk.subarray(pos, nl));
        }
        pos = nl + 1;
      }
    }

    if (!drainingOversized && carry && carry.length > 0) {
      if (carry.length > maxLineBytes) {
        stats.oversizedLines += 1;
      } else {
        processCompleteLine(carry);
      }
    }
  } catch (err) {
    // Propagate unexpected callback exceptions; only treat I/O failures as readFailed.
    const code = (err as NodeJS.ErrnoException)?.code;
    if (typeof code === "string") {
      stats.readFailed = true;
    } else {
      throw err;
    }
  } finally {
    await handle?.close().catch(() => {});
  }

  return stats;
}

export function addUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

export function addMcpCategory(list: McpCategory[], category: McpCategory): void {
  if (!list.includes(category)) list.push(category);
}

export function getDefaultAppData(
  homeDir: string,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>
): string {
  if (platform === "win32") return env.APPDATA || path.join(homeDir, "AppData", "Roaming");
  if (platform === "darwin") return path.join(homeDir, "Library", "Application Support");
  return env.XDG_CONFIG_HOME || path.join(homeDir, ".config");
}

export function getDefaultLocalAppData(
  homeDir: string,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>
): string {
  if (platform === "win32") return env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
  if (platform === "darwin") return path.join(homeDir, "Library", "Application Support");
  return env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
}
