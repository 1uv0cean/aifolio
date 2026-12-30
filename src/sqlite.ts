import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SqliteOpenStatus =
  | "ok"
  | "absent"
  | "locked"
  | "unsupported_wal"
  | "unsupported_runtime"
  | "error";

export interface ReadOnlyDb {
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  close(): void;
}

export interface SqliteOpenResult {
  db: ReadOnlyDb | null;
  status: SqliteOpenStatus;
}

interface NodeSqliteStatement {
  all(...params: unknown[]): unknown[];
}

interface NodeSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (filePath: string, opts?: { open?: boolean; readOnly?: boolean }) => NodeSqliteDatabase;
}

interface SqlJsDatabase {
  exec(sql: string, params?: unknown[]): Array<{ columns: string[]; values: unknown[][] }>;
  close(): void;
}

interface SqlJsModule {
  default?: (config?: Record<string, unknown>) => Promise<{ Database: new (data?: Uint8Array) => SqlJsDatabase }>;
}

const OWNER_FILE = "owner.json";
const OWNER_MARKER = "aifolio-sqlite-temp";
const MAX_DB_BYTES = 100 * 1024 * 1024;
const STALE_TEMP_AGE_MS = 3_600_000;

const activeTempDirs = new Set<string>();
let hooksInstalled = false;
let sqlJsPromise: Promise<{ Database: new (data?: Uint8Array) => SqlJsDatabase } | null> | null = null;

function getPrivateTempRoot(homeDir = os.homedir()): string {
  return path.join(homeDir, ".aifolio", "tmp-sqlite");
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup.
  }
  activeTempDirs.delete(dir);
}

function installExitCleanup(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const sweep = () => {
    for (const dir of [...activeTempDirs]) cleanupDir(dir);
  };
  process.once("exit", sweep);
  process.once("SIGINT", () => {
    sweep();
    process.exit(130);
  });
  process.once("SIGTERM", () => {
    sweep();
    process.exit(143);
  });
}

function isPidDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ESRCH";
  }
}

/**
 * Reclaims ONLY positively identified stale directories inside the app-private
 * `~/.aifolio/tmp-sqlite` root whose owner.json marker matches and whose PID is dead.
 * Never scans or deletes arbitrary directories in os.tmpdir().
 */
export function reclaimStaleTempDirs(homeDir = os.homedir()): void {
  const root = getPrivateTempRoot(homeDir);
  if (!fs.existsSync(root)) return;
  try {
    const rootLst = fs.lstatSync(root);
    if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) return;
    const cutoff = Date.now() - STALE_TEMP_AGE_MS;
    for (const name of fs.readdirSync(root)) {
      const full = path.join(root, name);
      if (activeTempDirs.has(full)) continue;
      try {
        const lst = fs.lstatSync(full);
        if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
        const ownerPath = path.join(full, OWNER_FILE);
        const ownerLst = fs.lstatSync(ownerPath);
        if (!ownerLst.isFile() || ownerLst.isSymbolicLink() || ownerLst.size > 1024) continue;
        const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as {
          marker?: string;
          pid?: number;
          createdAt?: number;
        };
        if (owner.marker !== OWNER_MARKER) continue;
        if (typeof owner.createdAt !== "number" || owner.createdAt >= cutoff) continue;
        if (typeof owner.pid !== "number" || !isPidDead(owner.pid)) continue;
        fs.rmSync(full, { recursive: true, force: true });
      } catch {
        // Leave unknown, active, or inaccessible dirs strictly untouched.
      }
    }
  } catch {
    // Ignore errors listing private temp root.
  }
}

function inspectWalState(dbPath: string): "none" | "nonempty" | "unknown" {
  const walPath = `${dbPath}-wal`;
  try {
    const st = fs.lstatSync(walPath);
    if (st.isSymbolicLink() || !st.isFile()) return "unknown";
    return st.size > 0 ? "nonempty" : "none";
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return "none";
    return "unknown";
  }
}

function ensurePrivateTempRoot(homeDir = os.homedir()): string | null {
  const root = getPrivateTempRoot(homeDir);
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const lst = fs.lstatSync(root);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
    try {
      fs.chmodSync(root, 0o700);
    } catch {
      // Ignore POSIX chmod limitations on Windows.
    }
    return root;
  } catch {
    return null;
  }
}

function copyToPrivateTemp(
  dbPath: string,
  homeDir = os.homedir()
): { tempPath: string; cleanup: () => void } | null {
  const root = ensurePrivateTempRoot(homeDir);
  if (!root) return null;
  reclaimStaleTempDirs(homeDir);
  installExitCleanup();
  let dir: string | null = null;
  try {
    dir = fs.mkdtempSync(path.join(root, "snap-"));
    activeTempDirs.add(dir);
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Ignore POSIX chmod limitations on Windows.
    }
    fs.writeFileSync(
      path.join(dir, OWNER_FILE),
      JSON.stringify({ marker: OWNER_MARKER, pid: process.pid, createdAt: Date.now() }),
      { encoding: "utf8", mode: 0o600 }
    );
    const base = path.basename(dbPath);
    const tempPath = path.join(dir, base);
    fs.copyFileSync(dbPath, tempPath);
    try {
      fs.chmodSync(tempPath, 0o600);
    } catch {
      // Ignore chmod limits on Windows.
    }
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${dbPath}${suffix}`;
      try {
        const sLst = fs.lstatSync(sidecar);
        if (sLst.isFile() && !sLst.isSymbolicLink()) {
          if (sLst.size > MAX_DB_BYTES) {
            cleanupDir(dir);
            return null;
          }
          fs.copyFileSync(sidecar, `${tempPath}${suffix}`);
          try {
            fs.chmodSync(`${tempPath}${suffix}`, 0o600);
          } catch {
            // Ignore chmod limits on Windows.
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          cleanupDir(dir);
          return null;
        }
      }
    }
    const capturedDir = dir;
    return {
      tempPath,
      cleanup: () => cleanupDir(capturedDir),
    };
  } catch {
    if (dir) cleanupDir(dir);
    return null;
  }
}

export interface OpenSqliteOptions {
  homeDir?: string;
}

export async function openReadOnlySqlite(
  dbPath: string,
  opts: OpenSqliteOptions = {}
): Promise<SqliteOpenResult> {
  if (!fs.existsSync(dbPath)) return { db: null, status: "absent" };

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(dbPath);
    if (!lst.isFile() || lst.isSymbolicLink()) return { db: null, status: "error" };
  } catch {
    return { db: null, status: "locked" };
  }

  // 1) Prefer Node >= 22.13 unflagged built-in node:sqlite with readOnly: true.
  let nativeSupported = false;
  try {
    const mod = (await import("node:sqlite" as string)) as NodeSqliteModule;
    if (typeof mod?.DatabaseSync === "function") {
      nativeSupported = true;
      let db: NodeSqliteDatabase | null = null;
      let tempCleanup: (() => void) | null = null;
      // Enforce 100 MiB size bound before BOTH live open and fallback copy!
      if (lst.size > MAX_DB_BYTES) return { db: null, status: "locked" };
      try {
        db = new mod.DatabaseSync(dbPath, { open: true, readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 1000;");
        } catch {
          // Ignore pragma rejection on read-only handles.
        }
      } catch {
        // Refuse raw file copy if WAL is present or indeterminate (prevents inconsistent snapshot)!
        if (inspectWalState(dbPath) !== "none") return { db: null, status: "unsupported_wal" };
        const temp = copyToPrivateTemp(dbPath, opts.homeDir);
        if (!temp) return { db: null, status: "locked" };
        tempCleanup = temp.cleanup;
        try {
          db = new mod.DatabaseSync(temp.tempPath, { open: true, readOnly: true });
        } catch {
          tempCleanup();
          return { db: null, status: "locked" };
        }
      }
      const liveDb = db;
      return {
        status: "ok",
        db: {
          queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
            return liveDb.prepare(sql).all(...params) as T[];
          },
          close(): void {
            try {
              liveDb.close();
            } catch {
              // Ignore close error.
            }
            tempCleanup?.();
          },
        },
      };
    }
  } catch {
    // Fall through to optional sql.js only if user installed it separately.
  }

  // 2) Optional fallback: sql.js WASM (fail closed on active or ambiguous WAL and >100 MiB).
  const walState = inspectWalState(dbPath);
  if (walState !== "none") return { db: null, status: "unsupported_wal" };
  if (lst.size > MAX_DB_BYTES) return { db: null, status: "error" };

  try {
    if (!sqlJsPromise) {
      sqlJsPromise = (async () => {
        const sqlJsMod = (await import("sql.js")) as unknown as SqlJsModule;
        if (!sqlJsMod?.default) return null;
        return sqlJsMod.default();
      })().catch(() => null);
    }
    const SQL = await sqlJsPromise;
    if (!SQL) return { db: null, status: nativeSupported ? "error" : "unsupported_runtime" };

    const buffer = fs.readFileSync(dbPath);
    const db = new SQL.Database(new Uint8Array(buffer));
    return {
      status: "ok",
      db: {
        queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
          const results = db.exec(sql, params.length ? params : undefined);
          if (!results.length) return [];
          const { columns, values } = results[0];
          return values.map((row) => {
            const obj: Record<string, unknown> = {};
            columns.forEach((col, i) => {
              obj[col] = row[i];
            });
            return obj as T;
          });
        },
        close(): void {
          try {
            db.close();
          } catch {
            // Ignore close error.
          }
        },
      },
    };
  } catch {
    return { db: null, status: "locked" };
  }
}

export function listTables(db: ReadOnlyDb): Set<string> {
  try {
    const rows = db.queryAll<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'");
    return new Set(rows.map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}

export function listColumns(db: ReadOnlyDb, tableName: string): Set<string> {
  if (!/^[A-Za-z0-9_]+$/.test(tableName)) return new Set();
  try {
    const rows = db.queryAll<{ name: string }>(`PRAGMA table_info(${tableName})`);
    return new Set(rows.map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}
