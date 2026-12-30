import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ReadOnlyDb {
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  close(): void;
}

interface NodeSqliteStatement {
  all(...params: unknown[]): unknown[];
}

interface NodeSqliteDatabase {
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

function copyToTemp(dbPath: string): { tempPath: string; cleanup: () => void } | null {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-db-"));
    const base = path.basename(dbPath);
    const tempPath = path.join(dir, base);
    fs.copyFileSync(dbPath, tempPath);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.copyFileSync(sidecar, `${tempPath}${suffix}`);
        } catch {
          // Optional sidecar copy failure should not fail read.
        }
      }
    }
    return {
      tempPath,
      cleanup: () => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup.
        }
      },
    };
  } catch {
    return null;
  }
}

export async function openReadOnlySqlite(dbPath: string): Promise<ReadOnlyDb | null> {
  if (!fs.existsSync(dbPath)) return null;

  // 1) Prefer Node 22+ built-in node:sqlite (native WAL support, zero WASM overhead).
  try {
    const mod = (await import("node:sqlite" as string)) as NodeSqliteModule;
    if (mod?.DatabaseSync) {
      let db: NodeSqliteDatabase | null = null;
      let tempCleanup: (() => void) | null = null;
      try {
        db = new mod.DatabaseSync(dbPath, { open: true, readOnly: true });
      } catch {
        const temp = copyToTemp(dbPath);
        if (temp) {
          tempCleanup = temp.cleanup;
          db = new mod.DatabaseSync(temp.tempPath, { open: true, readOnly: true });
        }
      }
      if (db) {
        const liveDb = db;
        return {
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
        };
      }
    }
  } catch {
    // Fall back to sql.js WASM on Node 18/20 or restricted builds.
  }

  // 2) Fallback: pure-WASM sql.js (zero native node-gyp build required).
  try {
    const sqlJsMod = (await import("sql.js")) as unknown as SqlJsModule & {
      Database?: new (data?: Uint8Array) => SqlJsDatabase;
    };
    const init = sqlJsMod.default;
    if (!init) return null;
    const SQL = await init();
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(dbPath);
    } catch {
      const temp = copyToTemp(dbPath);
      if (!temp) return null;
      try {
        buffer = fs.readFileSync(temp.tempPath);
      } finally {
        temp.cleanup();
      }
    }
    const db = new SQL.Database(new Uint8Array(buffer));
    return {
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
    };
  } catch {
    return null;
  }
}

export function listTables(db: ReadOnlyDb): Set<string> {
  try {
    const rows = db.queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table'"
    );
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
