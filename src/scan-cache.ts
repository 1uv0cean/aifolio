import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CACHE_VERSION = 2;
const CACHE_TTL_MS = 7 * 86_400_000;
const MAX_CACHE_ENTRIES = 5_000;

export interface CachedFileEntry<T = unknown> {
  v: number;
  size: number;
  mtimeMs: number;
  expiresAt: number;
  data: T;
}

interface CacheFileShape {
  version: number;
  entries: Record<string, CachedFileEntry>;
}

export function getScanCachePath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".aifolio", "scan-cache-v2.json");
}

export function hashFileKey(adapterId: string, parserVersion: number, filePath: string): string {
  return createHash("sha256")
    .update(`${adapterId}:v${parserVersion}:${path.resolve(filePath)}`, "utf8")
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

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const lst = fs.lstatSync(this.filePath);
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 16 * 1024 * 1024) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<CacheFileShape>;
      if (parsed.version !== CACHE_VERSION || !parsed.entries || typeof parsed.entries !== "object") {
        return;
      }
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed.entries)) {
        if (!v || typeof v !== "object") continue;
        if (v.v !== CACHE_VERSION || typeof v.size !== "number" || typeof v.mtimeMs !== "number") continue;
        if (typeof v.expiresAt !== "number" || v.expiresAt < now) {
          this.dirty = true;
          continue;
        }
        this.entries.set(k, v);
      }
    } catch {
      // Corrupt cache is ignored cleanly and rebuilt.
      this.entries.clear();
    }
  }

  get<T>(
    adapterId: string,
    parserVersion: number,
    filePath: string,
    stat: { size: number; mtimeMs: number }
  ): T | null {
    if (!this.enabled) return null;
    const key = hashFileKey(adapterId, parserVersion, filePath);
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (hit.v !== CACHE_VERSION || hit.size !== stat.size || Math.abs(hit.mtimeMs - stat.mtimeMs) > 1) {
      return null;
    }
    if (hit.expiresAt < Date.now()) {
      this.entries.delete(key);
      this.dirty = true;
      return null;
    }
    // LRU touch
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.data as T;
  }

  set<T>(
    adapterId: string,
    parserVersion: number,
    filePath: string,
    stat: { size: number; mtimeMs: number },
    data: T
  ): void {
    if (!this.enabled) return;
    const key = hashFileKey(adapterId, parserVersion, filePath);
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, {
      v: CACHE_VERSION,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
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
    const dir = path.dirname(this.filePath);
    if (!ensurePrivateDir(dir)) return;
    const obj: Record<string, CachedFileEntry> = {};
    for (const [k, v] of this.entries) obj[k] = v;
    const tmpPath = path.join(dir, `.scan-cache-${process.pid}-${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmpPath, JSON.stringify({ version: CACHE_VERSION, entries: obj }), {
        encoding: "utf8",
        mode: 0o600,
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

export function clearScanCache(homeDir = os.homedir()): boolean {
  const filePath = getScanCachePath(homeDir);
  if (!fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}
