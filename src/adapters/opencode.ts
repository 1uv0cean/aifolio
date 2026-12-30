import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer } from "../privacy.js";
import { listColumns, listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addMcpCategory,
  addUnique,
  createEmptySignal,
  readJsonSafe,
  toDateBucket,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const opencodeAdapter: ToolAdapter = {
  id: "opencode",
  name: "OpenCode",
  kind: "CLI",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const seenMcp = new Set<string>();
    const dbCandidates = [
      path.join(opts.localAppDataDir, "opencode", "opencode.db"),
      path.join(opts.homeDir, ".local", "share", "opencode", "opencode.db"),
    ];

    const configCandidates = [
      path.join(opts.homeDir, ".config", "opencode", "opencode.json"),
      ...opts.projectDirs.map((d) => path.join(d, "opencode.json")),
    ];

    for (const cfgPath of configCandidates) {
      const cfg = readJsonSafe<Record<string, unknown>>(cfgPath);
      if (!cfg) continue;
      if (cfg.mcp && typeof cfg.mcp === "object") {
        for (const name of Object.keys(cfg.mcp as Record<string, unknown>)) {
          if (seenMcp.has(name)) continue;
          seenMcp.add(name);
          signal.harness.mcpCount += 1;
          addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
        }
      }
      signal.detected = true;
    }

    const dbPath = dbCandidates.find((p) => fs.existsSync(p));
    if (!dbPath) return signal;

    const db = await openReadOnlySqlite(dbPath);
    if (!db) return signal;

    try {
      const tables = listTables(db);
      const sessionTable = tables.has("session") ? "session" : tables.has("sessions") ? "sessions" : null;
      if (sessionTable) {
        const cols = listColumns(db, sessionTable);
        const tsCol = cols.has("time_created")
          ? "time_created"
          : cols.has("created_at")
            ? "created_at"
            : null;
        const rows = db.queryAll<Record<string, unknown>>(
          tsCol ? `SELECT ${tsCol} AS ts FROM ${sessionTable}` : `SELECT 1 AS ok FROM ${sessionTable}`
        );
        for (const row of rows) {
          const ts = row.ts;
          if (ts !== undefined && ts !== null) {
            const ms = typeof ts === "number" ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(String(ts));
            if (!Number.isNaN(ms) && ms < opts.cutoffMs) continue;
            const date = toDateBucket(ts);
            if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + 1;
          }
          signal.sessions += 1;
        }
      }

      const partTable = tables.has("part") ? "part" : tables.has("parts") ? "parts" : null;
      if (partTable) {
        const cntRows = db.queryAll<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${partTable}`);
        const totalParts = Number(cntRows[0]?.cnt ?? 0);
        if (totalParts > 0) {
          signal.agentic.totalToolCalls += Math.min(totalParts, signal.sessions * 20);
        }
      }

      if (signal.sessions > 0) {
        signal.detected = true;
        signal.agentic.tasks += signal.sessions;
        signal.modelTiers.balanced += signal.sessions;
        signal.spectrum.feature += Math.max(1, Math.round(signal.sessions * 0.6));
        signal.spectrum.debug += Math.max(0, Math.round(signal.sessions * 0.4));
        addUnique(signal.modes, "Agentic");
        signal.note = "SQLite metadata aggregate";
      }
    } catch {
      // Ignore unexpected OpenCode DB schema.
    } finally {
      db.close();
    }

    return signal;
  },
};
