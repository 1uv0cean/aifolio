import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SqliteOpenStatus = "ok" | "absent" | "locked" | "unsupported_wal" | "error";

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

const activeTempDirs = new Set<string>();
let hooksInstalled = false;
let sqlJsPromise: Promise<{ Database: new (data?: Uint8Array) => SqlJsDatabase } | null> | null = null;
const MAX_FALLBACK_DB_BYTES = 100 * 1024 * 1024;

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

/**
 * Conservatively reclaim stale owned temp copy directories older than 1 hour.
 */
export function reclaimStaleTempDirs(): void {
  try {
    const tmp = os.tmpdir();
    const cutoff = Date.now() - 3_600_000;
    for (const name of fs.readdirSync(tmp)) {
      if (!name.startsWith("aifolio-db-")) continue;
      const full = path.join(tmp, name);
      try {
        const lst = fs.lstatSync(full);
        if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
        if (lst.mtimeMs < cutoff) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {
        // Ignore inaccessible or busy dirs.
      }
    }
  } catch {
    // Ignore tmpdir listing errors.
  }
}

function hasNonEmptyWal(dbPath: string): boolean {
  try {
    const walPath = `${dbPath}-wal`;
    if (!fs.existsSync(walPath)) return false;
    return fs.statSync(walPath).size > 0;
  } catch {
    return false;
  }
}

function copyToPrivateTemp(dbPath: string): { tempPath: string; cleanup: () => void } | null {
  installExitCleanup();
  let dir: string | null = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-db-"));
    activeTempDirs.add(dir);
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Ignore chmod limits on Windows.
    }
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
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, `${tempPath}${suffix}`);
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

export async function openReadOnlySqlite(dbPath: string): Promise<SqliteOpenResult> {
  reclaimStaleTempDirs();
  if (!fs.existsSync(dbPath)) return { db: null, status: "absent" };

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(dbPath);
    if (!lst.isFile() || lst.isSymbolicLink()) return { db: null, status: "error" };
  } catch {
    return { db: null, status: "locked" };
  }

  // 1) Prefer Node 22.5+ built-in node:sqlite (native WAL support, zero disk copy when possible).
  try {
    const mod = (await import("node:sqlite" as string)) as NodeSqliteModule;
    if (mod?.DatabaseSync) {
      let db: NodeSqliteDatabase | null = null;
      let tempCleanup: (() => void) | null = null;
      try {
        db = new mod.DatabaseSync(dbPath, { open: true, readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 1000;");
        } catch {
          // Ignore pragma rejection on read-only handles.
        }
      } catch {
        const temp = copyToPrivateTemp(dbPath);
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
    // Fall through to optional sql.js fallback only if user installed it separately.
  }

  // 2) Optional fallback: sql.js WASM (never silently read stale main-only file with active WAL!).
  if (hasNonEmptyWal(dbPath)) return { db: null, status: "unsupported_wal" };
  if (lst.size > MAX_FALLBACK_DB_BYTES) return { db: null, status: "error" };

  try {
    if (!sqlJsPromise) {
      sqlJsPromise = (async () => {
        const sqlJsMod = (await import("sql.js")) as unknown as SqlJsModule;
        if (!sqlJsMod?.default) return null;
        return sqlJsMod.default();
      })().catch(() => null);
    }
    const SQL = await sqlJsPromise;
    if (!SQL) return { db: null, status: "error" };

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
