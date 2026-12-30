import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ScanCache } from "../scan-cache.js";
import type {
  InstructionType,
  McpCategory,
  ModelTiers,
  TelemetryLevel,
  ToolId,
  ToolMode,
  ToolReasonCode,
} from "../schema.js";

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

export function makeWindowKey(cutoffMs: number, nowMs: number): string {
  const startIso = cutoffMs > 0 ? new Date(cutoffMs).toISOString().slice(0, 10) : "0000-01-01";
  const endIso = new Date(nowMs).toISOString().slice(0, 10);
  return `${startIso}_${endIso}`;
}

export function toDateBucket(rawTimestamp: unknown, nowMs = Date.now()): string | null {
  const ms = getTimestampMs(rawTimestamp, nowMs);
  return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
}

export interface TimestampClassification {
  ms: number | null;
  kind: "ok" | "missing" | "invalid" | "future";
  rawMs: number | null;
}

function isValidCalendarDateStr(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const ISO_WITH_OFFSET_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):?(\d{2}))$/i;

/**
 * Classifies timestamps while distinguishing missing/invalid from future (> nowMs).
 * String timestamps require an explicit UTC offset (Z or ±HH:?MM) and a real calendar date.
 */
export function classifyTimestamp(rawTimestamp: unknown, nowMs = Date.now()): TimestampClassification {
  if (rawTimestamp === null || rawTimestamp === undefined || rawTimestamp === "") {
    return { ms: null, kind: "missing", rawMs: null };
  }
  let ms: number;
  if (typeof rawTimestamp === "number") {
    if (!Number.isFinite(rawTimestamp)) return { ms: null, kind: "invalid", rawMs: null };
    ms = rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  } else if (typeof rawTimestamp === "string") {
    const trimmed = rawTimestamp.trim();
    const m = ISO_WITH_OFFSET_RE.exec(trimmed);
    if (!m) return { ms: null, kind: "invalid", rawMs: null };
    if (!isValidCalendarDateStr(m[1])) return { ms: null, kind: "invalid", rawMs: null };
    const hour = Number(m[2]);
    const min = Number(m[3]);
    const sec = Number(m[4]);
    if (hour > 23 || min > 59 || sec > 59) return { ms: null, kind: "invalid", rawMs: null };
    if (m[6] !== undefined && (Number(m[6]) > 23 || Number(m[7]) > 59)) {
      return { ms: null, kind: "invalid", rawMs: null };
    }
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) return { ms: null, kind: "invalid", rawMs: null };
    ms = parsed;
  } else {
    return { ms: null, kind: "invalid", rawMs: null };
  }
  if (ms < Date.UTC(2020, 0, 1)) return { ms: null, kind: "invalid", rawMs: ms };
  if (ms > nowMs) return { ms: null, kind: "future", rawMs: ms };
  return { ms, kind: "ok", rawMs: ms };
}

/**
 * Strict timestamp parser rejecting future timestamps beyond nowMs.
 */
export function getTimestampMs(rawTimestamp: unknown, nowMs = Date.now()): number | null {
  return classifyTimestamp(rawTimestamp, nowMs).ms;
}

/**
 * Bounded head+middle+tail content fingerprint (first 4 KiB + middle 4 KiB + last 4 KiB + size)
 * to detect equal-size, preserved-mtime replacements without hashing full logs.
 */
export async function fingerprintFileHeadTail(filePath: string, size: number): Promise<string | null> {
  const SAMPLE = 4096;
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const h = createHash("sha256");
    h.update(String(size));
    h.update(":");
    if (size <= SAMPLE * 3) {
      const buf = Buffer.allocUnsafe(Math.max(0, size));
      if (size > 0) {
        const { bytesRead } = await handle.read(buf, 0, size, 0);
        h.update(buf.subarray(0, bytesRead));
      }
    } else {
      const head = Buffer.allocUnsafe(SAMPLE);
      const mid = Buffer.allocUnsafe(SAMPLE);
      const tail = Buffer.allocUnsafe(SAMPLE);
      const midOffset = Math.floor((size - SAMPLE) / 2);
      const r1 = await handle.read(head, 0, SAMPLE, 0);
      const r2 = await handle.read(mid, 0, SAMPLE, midOffset);
      const r3 = await handle.read(tail, 0, SAMPLE, size - SAMPLE);
      h.update(head.subarray(0, r1.bytesRead));
      h.update(":");
      h.update(mid.subarray(0, r2.bytesRead));
      h.update(":");
      h.update(tail.subarray(0, r3.bytesRead));
    }
    return h.digest("hex").slice(0, 16);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function isUncPath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//");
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

export function statRegularFile(filePath: string): { size: number; mtimeMs: number; ctimeMs: number } | null {
  try {
    if (isUncPath(filePath)) return null;
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    return { size: lst.size, mtimeMs: lst.mtimeMs, ctimeMs: lst.ctimeMs };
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
  ctimeMs?: number;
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
 * - Verifies rootDir with lstatSync + realpathSync once.
 * - Rejects symlinks via Dirent.isSymbolicLink() without redundant per-directory realpathSync syscalls.
 * - Matches file names before lstatSync and marks truncated=true on depth or entry-budget overflow.
 */
export function walkFilesSafe(rootDir: string, opts: WalkFilesOptions): WalkFilesResult {
  const result: WalkFilesResult = {
    files: [],
    truncated: false,
    skippedUnreadable: 0,
    skippedSymlinks: 0,
  };
  if (!rootDir || isUncPath(rootDir) || !fs.existsSync(rootDir)) return result;

  try {
    const lst = fs.lstatSync(rootDir);
    if (lst.isSymbolicLink()) {
      result.skippedSymlinks += 1;
      return result;
    }
    if (!lst.isDirectory()) return result;
    fs.realpathSync(rootDir);
  } catch {
    result.skippedUnreadable += 1;
    return result;
  }

  const maxDepth = opts.maxDepth ?? 5;
  const maxFiles = opts.maxFiles ?? 1500;
  const maxVisited = opts.maxVisitedEntries ?? 12_000;
  const minMtimeMs = opts.minMtimeMs ?? 0;
  let visited = 0;

  function visit(dir: string, depth: number): void {
    if (visited >= maxVisited) {
      result.truncated = true;
      return;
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
        if (depth >= maxDepth) {
          result.truncated = true;
          continue;
        }
        visit(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (!opts.matchName(fullPath, entry.name)) continue;
        try {
          const lst = fs.lstatSync(fullPath);
          if (lst.isSymbolicLink()) {
            result.skippedSymlinks += 1;
            continue;
          }
          if (lst.mtimeMs < minMtimeMs) continue;
          result.files.push({ path: fullPath, size: lst.size, mtimeMs: lst.mtimeMs, ctimeMs: lst.ctimeMs });
        } catch {
          result.skippedUnreadable += 1;
        }
      }
    }
  }

  visit(rootDir, 0);

  if (result.files.length > maxFiles) {
    result.files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    result.files = result.files.slice(0, maxFiles);
    result.truncated = true;
  }

  return result;
}

/**
 * Async, bounded, symlink-safe filesystem traversal so multiple adapters can
 * overlap directory scans concurrently on libuv's I/O pool.
 */
export async function walkFilesSafeAsync(
  rootDir: string,
  opts: WalkFilesOptions
): Promise<WalkFilesResult> {
  const result: WalkFilesResult = {
    files: [],
    truncated: false,
    skippedUnreadable: 0,
    skippedSymlinks: 0,
  };
  if (!rootDir || isUncPath(rootDir)) return result;

  let rootReal = "";
  try {
    const lst = await fs.promises.lstat(rootDir);
    if (lst.isSymbolicLink()) {
      result.skippedSymlinks += 1;
      return result;
    }
    if (!lst.isDirectory()) return result;
    rootReal = await fs.promises.realpath(rootDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      result.skippedUnreadable += 1;
    }
    return result;
  }
  const normRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const normPrefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  const isWithinRoot = (candidate: string): boolean => {
    const resolved = path.resolve(candidate);
    const norm = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    return norm === normRoot || norm.startsWith(normPrefix);
  };

  const maxDepth = opts.maxDepth ?? 5;
  const maxFiles = opts.maxFiles ?? 1500;
  const maxVisited = opts.maxVisitedEntries ?? 12_000;
  const minMtimeMs = opts.minMtimeMs ?? 0;
  const dirConcurrency = 16;
  const statConcurrency = 16;
  let activeStats = 0;
  const statWaiters: Array<() => void> = [];
  const withStatSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (activeStats >= statConcurrency) {
      await new Promise<void>((resolve) => statWaiters.push(resolve));
    }
    activeStats += 1;
    try {
      return await fn();
    } finally {
      activeStats -= 1;
      const next = statWaiters.shift();
      if (next) next();
    }
  };
  let visited = 0;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootReal, depth: 0 }];
  let qIdx = 0;
  const active = new Set<Promise<void>>();

  const launchMore = () => {
    while (active.size < dirConcurrency && qIdx < queue.length && visited < maxVisited) {
      const item = queue[qIdx++];
      const p = processDir(item).finally(() => {
        active.delete(p);
      });
      active.add(p);
    }
  };

  const processDir = async (item: { dir: string; depth: number }) => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(item.dir, { withFileTypes: true });
    } catch {
      result.skippedUnreadable += 1;
      return;
    }
    const fileChecks: string[] = [];
    for (const entry of entries) {
      visited += 1;
      if (visited > maxVisited) {
        result.truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) {
        result.skippedSymlinks += 1;
        continue;
      }
      const fullPath = path.join(item.dir, entry.name);
      if (!isWithinRoot(fullPath)) {
        result.skippedSymlinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        if (opts.skipDirNames && opts.skipDirNames.has(entry.name)) continue;
        if (item.depth >= maxDepth) {
          result.truncated = true;
          continue;
        }
        queue.push({ dir: fullPath, depth: item.depth + 1 });
        launchMore();
      } else if (entry.isFile()) {
        if (!opts.matchName(fullPath, entry.name)) continue;
        fileChecks.push(fullPath);
      }
    }
    if (fileChecks.length > 0) {
      await Promise.all(
        fileChecks.map((fullPath) =>
          withStatSlot(async () => {
            try {
              const lst = await fs.promises.lstat(fullPath);
              if (lst.isSymbolicLink()) {
                result.skippedSymlinks += 1;
                return;
              }
              if (lst.mtimeMs < minMtimeMs) return;
              result.files.push({ path: fullPath, size: lst.size, mtimeMs: lst.mtimeMs, ctimeMs: lst.ctimeMs });
            } catch {
              result.skippedUnreadable += 1;
            }
          })
        )
      );
    }
  };

  launchMore();
  while (active.size > 0) {
    await Promise.race(active);
    launchMore();
  }
  if (qIdx < queue.length) {
    result.truncated = true;
  }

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
const B_ESCAPED_U = Buffer.from("\\u");

/**
 * Detects JSON Unicode escapes targeting printable ASCII (\u0020..\u007f) so
 * pre-filters never miss escaped JSON keys/values/IDs while still ignoring ANSI
 * escapes (\u001b) and non-ASCII Unicode sequences (e.g. \uac00).
 */
export function hasAsciiUnicodeEscape(buf: Buffer): boolean {
  let from = 0;
  while (from <= buf.length - 6) {
    const idx = buf.indexOf(B_ESCAPED_U, from);
    if (idx === -1) return false;
    if (
      idx + 5 < buf.length &&
      buf[idx + 2] === 0x30 &&
      buf[idx + 3] === 0x30 &&
      buf[idx + 4] >= 0x32 &&
      buf[idx + 4] <= 0x37
    ) {
      return true;
    }
    from = idx + 2;
  }
  return false;
}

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
 * - Slices buffer strictly to `bytesRead` before searching LF so uninitialized bytes are never read.
 * - Checks marker bytes before UTF-8 decode and JSON.parse().
 * - Drains oversized lines (> maxLineBytes) without allocating huge strings.
 */
export async function streamJsonlBytes(
  filePath: string,
  onRecord: (record: Record<string, unknown>) => void,
  opts: {
    byteMatchers?: readonly Buffer[];
    byteFilter?: (lineBuf: Buffer) => boolean;
    maxLineBytes?: number;
  } = {}
): Promise<StreamJsonlStats> {
  const maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const byteMatchers = opts.byteMatchers;
  const byteFilter = opts.byteFilter;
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
      if (
        byteMatchers &&
        byteMatchers.length > 0 &&
        !hasAsciiUnicodeEscape(trimmed) &&
        !bufferMatchesAny(trimmed, byteMatchers)
      ) {
        return;
      }
      if (byteFilter && !byteFilter(trimmed)) {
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
      const view = chunk.subarray(0, bytesRead);

      let pos = 0;
      while (pos < bytesRead) {
        const nl = view.indexOf(LF, pos);
        if (drainingOversized) {
          if (nl === -1) {
            pos = bytesRead;
            break;
          }
          drainingOversized = false;
          pos = nl + 1;
          continue;
        }

        if (nl === -1) {
          const tailLen = bytesRead - pos;
          const totalLen = (carry ? carry.length : 0) + tailLen;
          if (totalLen > maxLineBytes) {
            stats.oversizedLines += 1;
            carry = null;
            drainingOversized = true;
          } else if (carry) {
            carry = Buffer.concat([carry, view.subarray(pos, bytesRead)]);
          } else {
            carry = Buffer.from(view.subarray(pos, bytesRead));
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
            const combined = segLen > 0 ? Buffer.concat([carry, view.subarray(pos, nl)]) : carry;
            carry = null;
            processCompleteLine(combined);
          }
        } else if (segLen > maxLineBytes) {
          stats.oversizedLines += 1;
        } else if (segLen > 0) {
          processCompleteLine(view.subarray(pos, nl));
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
