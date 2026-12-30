import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer } from "../privacy.js";
import { listColumns, listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addMcpCategory,
  addUnique,
  createEmptySignal,
  getTimestampMs,
  readJsonSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const opencodeAdapter: ToolAdapter = {
  id: "opencode",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const seenMcp = new Set<string>();
    const dbCandidates = [
      path.join(opts.localAppDataDir, "opencode", "opencode.db"),
      path.join(opts.homeDir, ".local", "share", "opencode", "opencode.db"),
    ];

    const configCandidates = [
      path.join(opts.homeDir, ".config", "opencode", "opencode.json"),
      ...opts.projectDirs.map((d) => path.join(d, "opencode.json")),
    ];

    let configFound = false;
    for (const cfgPath of configCandidates) {
      const cfg = readJsonSafe<Record<string, unknown>>(cfgPath);
      if (!cfg) continue;
      configFound = true;
      if (cfg.mcp && typeof cfg.mcp === "object") {
        for (const name of Object.keys(cfg.mcp as Record<string, unknown>)) {
          if (seenMcp.has(name)) continue;
          seenMcp.add(name);
          signal.harness.mcpRegistrations += 1;
          addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
        }
      }
    }

    const dbPath = dbCandidates.find((p) => fs.existsSync(p));
    let anyDbError = false;
    let unsupportedRuntime = false;

    if (dbPath) {
      const opened = await openReadOnlySqlite(dbPath, { homeDir: opts.homeDir });
      if (opened.status === "unsupported_runtime") {
        unsupportedRuntime = true;
        signal.coverage.skippedUnreadable += 1;
      } else if (opened.status === "locked" || opened.status === "unsupported_wal" || opened.status === "error") {
        anyDbError = true;
        signal.coverage.skippedUnreadable += 1;
      } else if (opened.db) {
        try {
          const tables = listTables(opened.db);
          const sessionTable = tables.has("session") ? "session" : tables.has("sessions") ? "sessions" : null;
          if (sessionTable) {
            const cols = listColumns(opened.db, sessionTable);
            const tsCol = cols.has("time_created")
              ? "time_created"
              : cols.has("created_at")
                ? "created_at"
                : null;
            const rows = opened.db.queryAll<Record<string, unknown>>(
              tsCol ? `SELECT ${tsCol} AS ts FROM ${sessionTable}` : `SELECT 1 AS ok FROM ${sessionTable}`
            );
            for (const row of rows) {
              if (row.ts !== undefined && row.ts !== null) {
                const ms = getTimestampMs(row.ts, opts.nowMs);
                if (ms !== null && (ms < opts.cutoffMs || ms > opts.nowMs)) continue;
              }
              signal.sessions += 1;
            }
          }
        } catch {
          anyDbError = true;
          signal.coverage.skippedUnreadable += 1;
        } finally {
          opened.db.close();
        }
      }
    }

    // Strict metadata-only: ZERO fabricated toolCalls, tiers, or spectrum!
    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "metadata_only";
      signal.reasonCode = "metadata_only_sqlite";
      addUnique(signal.modes, "agentic");
    } else if (unsupportedRuntime) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "unsupported_runtime";
    } else if (anyDbError) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "locked_or_unreadable";
    } else if (configFound || signal.harness.mcpRegistrations > 0) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
