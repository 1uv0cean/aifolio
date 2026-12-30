import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CACHE_VERSION = 5;
const CACHE_TTL_MS = 7 * 86_400_000;
const MAX_CACHE_ENTRIES = 5_000;
const MAX_READ_BYTES = 16 * 1024 * 1024;
const MAX_WRITE_BYTES = 12 * 1024 * 1024;

export interface CachedFileEntry<T = unknown> {
  v: number;
  w: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  fp: string;
  earliestFutureTsMs: number | null;
  latestIncludedTsMs: number | null;
  expiresAt: number;
  data: T;
}

interface CacheFileShape {
  version: number;
  entries: Record<string, CachedFileEntry>;
}

export function getScanCachePath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".aifolio", "scan-cache-v5.json");
}

export function hashFileKey(
  adapterId: string,
  parserVersion: number,
  filePath: string,
  windowKey = ""
): string {
  return createHash("sha256")
    .update(`${adapterId}:v${parserVersion}:${windowKey}:${path.resolve(filePath)}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

function ensurePrivateDir(dirPath: string): boolean {
  try {
    if (fs.existsSync(dirPath)) {
      const lst = fs.lstatSync(dirPath);
      if (lst.isSymbolicLink() || !lst.isDirectory()) return false;
    } else {
      fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    }
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Ignore chmod limits on Windows filesystems.
    }
    return true;
  } catch {
    return false;
  }
}

function isValidEntryShape(v: unknown): v is CachedFileEntry {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  if (e.v !== CACHE_VERSION) return false;
  if (typeof e.w !== "string" || e.w.length > 64) return false;
  if (typeof e.size !== "number" || !Number.isFinite(e.size) || e.size < 0) return false;
  if (typeof e.mtimeMs !== "number" || !Number.isFinite(e.mtimeMs) || e.mtimeMs < 0) return false;
  if (typeof e.ctimeMs !== "number" || !Number.isFinite(e.ctimeMs) || e.ctimeMs < 0) return false;
  if (typeof e.fp !== "string" || e.fp.length > 32) return false;
  if (
    e.earliestFutureTsMs !== null &&
    (typeof e.earliestFutureTsMs !== "number" || !Number.isFinite(e.earliestFutureTsMs))
  ) {
    return false;
  }
  if (
    e.latestIncludedTsMs !== null &&
    (typeof e.latestIncludedTsMs !== "number" || !Number.isFinite(e.latestIncludedTsMs))
  ) {
    return false;
  }
  if (typeof e.expiresAt !== "number" || !Number.isFinite(e.expiresAt)) return false;
  if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) return false;
  const d = e.data as Record<string, unknown>;
  if (d.readFailed === true) return false;
  if (d.activeDates !== undefined && !Array.isArray(d.activeDates)) return false;
  return true;
}

export class ScanCache {
  private entries = new Map<string, CachedFileEntry>();
  private dirty = false;
  private readonly filePath: string;
  private readonly enabled: boolean;

  constructor(opts: { homeDir?: string; enabled?: boolean } = {}) {
    this.filePath = getScanCachePath(opts.homeDir);
    this.enabled = opts.enabled !== false;
    if (this.enabled) {
      this.load();
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const lst = fs.lstatSync(this.filePath);
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_READ_BYTES) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<CacheFileShape>;
      if (parsed.version !== CACHE_VERSION || !parsed.entries || typeof parsed.entries !== "object") {
        return;
      }
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed.entries)) {
        if (!isValidEntryShape(v)) {
          this.dirty = true;
          continue;
        }
        if (v.expiresAt < now) {
          this.dirty = true;
          continue;
        }
        this.entries.set(k, v);
      }
    } catch {
      this.entries.clear();
    }
  }

  get<T>(
    adapterId: string,
    parserVersion: number,
    filePath: string,
    stat: { size: number; mtimeMs: number; ctimeMs?: number; fp?: string },
    windowKey = "",
    nowMs = Date.now()
  ): T | null {
    if (!this.enabled) return null;
    const key = hashFileKey(adapterId, parserVersion, filePath, windowKey);
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (
      hit.v !== CACHE_VERSION ||
      hit.w !== windowKey ||
      hit.size !== stat.size ||
      hit.mtimeMs !== stat.mtimeMs ||
      hit.ctimeMs !== (stat.ctimeMs ?? 0) ||
      hit.fp !== (stat.fp ?? "")
    ) {
      return null;
    }
    if (typeof hit.earliestFutureTsMs === "number" && hit.earliestFutureTsMs <= nowMs) {
      this.entries.delete(key);
      this.dirty = true;
      return null;
    }
    if (typeof hit.latestIncludedTsMs === "number" && hit.latestIncludedTsMs > nowMs) {
      this.entries.delete(key);
      this.dirty = true;
      return null;
    }
    if (hit.expiresAt < Date.now()) {
      this.entries.delete(key);
      this.dirty = true;
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.data as T;
  }

  set<T>(
    adapterId: string,
    parserVersion: number,
    filePath: string,
    stat: { size: number; mtimeMs: number; ctimeMs?: number; fp?: string },
    data: T,
    windowKey = "",
    earliestFutureTsMs: number | null = null,
    latestIncludedTsMs: number | null = null
  ): void {
    if (!this.enabled) return;
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    if ((data as Record<string, unknown>).readFailed === true) return;
    const key = hashFileKey(adapterId, parserVersion, filePath, windowKey);
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, {
      v: CACHE_VERSION,
      w: windowKey,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: typeof stat.ctimeMs === "number" && Number.isFinite(stat.ctimeMs) ? stat.ctimeMs : 0,
      fp: stat.fp ?? "",
      earliestFutureTsMs:
        typeof earliestFutureTsMs === "number" && Number.isFinite(earliestFutureTsMs)
          ? earliestFutureTsMs
          : null,
      latestIncludedTsMs:
        typeof latestIncludedTsMs === "number" && Number.isFinite(latestIncludedTsMs)
          ? latestIncludedTsMs
          : null,
      expiresAt: Date.now() + CACHE_TTL_MS,
      data,
    });
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.dirty = true;
  }

  flush(): void {
    if (!this.enabled || !this.dirty) return;
    if (this.entries.size === 0) {
      try {
        if (fs.existsSync(this.filePath)) {
          const lst = fs.lstatSync(this.filePath);
          if (!lst.isSymbolicLink() && lst.isFile()) {
            fs.rmSync(this.filePath, { force: true });
          }
        }
        this.dirty = false;
      } catch {
        // Ignore cleanup failure.
      }
      return;
    }
    const dir = path.dirname(this.filePath);
    if (!ensurePrivateDir(dir)) return;

    let serialized = "";
    while (this.entries.size > 0) {
      const obj: Record<string, CachedFileEntry> = {};
      for (const [k, v] of this.entries) obj[k] = v;
      serialized = JSON.stringify({ version: CACHE_VERSION, entries: obj });
      if (Buffer.byteLength(serialized, "utf8") <= MAX_WRITE_BYTES) break;
      const dropCount = Math.max(1, Math.floor(this.entries.size * 0.1));
      const keys = [...this.entries.keys()].slice(0, dropCount);
      for (const k of keys) this.entries.delete(k);
    }
    if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_WRITE_BYTES) return;

    const tmpPath = path.join(dir, `.scan-cache-${process.pid}-${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmpPath, serialized, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      fs.renameSync(tmpPath, this.filePath);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort on Windows.
      }
      this.dirty = false;
    } catch {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

const KNOWN_CACHE_FILES = [
  "scan-cache-v1.json",
  "scan-cache-v2.json",
  "scan-cache-v3.json",
  "scan-cache-v4.json",
  "scan-cache-v5.json",
];

export function clearScanCache(homeDir = os.homedir()): boolean {
  const dir = path.join(homeDir, ".aifolio");
  let removed = false;
  for (const name of KNOWN_CACHE_FILES) {
    const filePath = path.join(dir, name);
    try {
      if (!fs.existsSync(filePath)) continue;
      const lst = fs.lstatSync(filePath);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      fs.rmSync(filePath, { force: true });
      removed = true;
    } catch {
      // Ignore missing or unreadable cache file.
    }
  }
  return removed;
}
