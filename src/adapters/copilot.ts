import fs from "node:fs";
import path from "node:path";
import { listColumns, listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addUnique,
  countNonEmptyEntries,
  createEmptySignal,
  getTimestampMs,
  isNonEmptyRegularFile,
  walkFilesSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const copilotAdapter: ToolAdapter = {
  id: "copilot",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const copilotHome = path.join(opts.homeDir, ".copilot");

    signal.harness.hooks += countNonEmptyEntries(path.join(copilotHome, "hooks"));

    for (const projDir of opts.projectDirs) {
      if (isNonEmptyRegularFile(path.join(projDir, ".github", "copilot-instructions.md"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "copilot-instructions.md");
      }
      const extraInst = countNonEmptyEntries(path.join(projDir, ".github", "instructions"), {
        allowedExtensions: [".md"],
      });
      if (extraInst > 0) {
        signal.harness.instructionFiles += extraInst;
        addUnique(signal.harness.instructionTypes, ".github/instructions");
      }
    }

    const dbPaths = [
      path.join(opts.appDataDir, "Code", "User", "globalStorage", "github.copilot-chat", "session-store.db"),
      path.join(copilotHome, "session-store.db"),
    ].filter((p) => fs.existsSync(p));

    const seenSessionIds = new Set<string>();
    let anyDbError = false;
    let unsupportedRuntime = false;

    for (const dbPath of dbPaths) {
      const opened = await openReadOnlySqlite(dbPath, { homeDir: opts.homeDir });
      if (opened.status === "unsupported_runtime") {
        unsupportedRuntime = true;
        signal.coverage.skippedUnreadable += 1;
        continue;
      }
      if (opened.status === "locked" || opened.status === "unsupported_wal" || opened.status === "error") {
        anyDbError = true;
        signal.coverage.skippedUnreadable += 1;
        continue;
      }
      if (!opened.db) continue;
      try {
        const tables = listTables(opened.db);
        if (tables.has("sessions")) {
          const cols = listColumns(opened.db, "sessions");
          const selectCols = ["id"];
          if (cols.has("created_at")) selectCols.push("created_at");
          const rows = opened.db.queryAll<Record<string, unknown>>(
            `SELECT ${selectCols.join(", ")} FROM sessions`
          );
          for (const row of rows) {
            const id = String(row.id ?? "");
            if (id && seenSessionIds.has(id)) continue;
            if (row.created_at) {
              const ms = getTimestampMs(row.created_at, opts.nowMs);
              if (ms !== null && (ms < opts.cutoffMs || ms > opts.nowMs)) continue;
            }
            if (id) seenSessionIds.add(id);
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

    const walked = walkFilesSafe(path.join(copilotHome, "session-state"), {
      maxDepth: 3,
      maxFiles: 1000,
      maxVisitedEntries: 5000,
      minMtimeMs: opts.cutoffMs,
      matchName: (_full, name) => name === "events.jsonl",
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;

    // Count session-state files not already represented by session IDs (metadata-only).
    for (const f of walked.files) {
      const parentId = path.basename(path.dirname(f.path));
      if (parentId && seenSessionIds.has(parentId)) continue;
      signal.sessions += 1;
    }

    // Strict metadata-only: ZERO fabricated toolCalls, tiers, or spectrum!
    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "metadata_only";
      signal.reasonCode = "metadata_only_sqlite";
      addUnique(signal.modes, "chat");
    } else if (unsupportedRuntime) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "unsupported_runtime";
    } else if (anyDbError) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "locked_or_unreadable";
    } else if (
      dbPaths.length > 0 ||
      signal.harness.hooks > 0 ||
      signal.harness.instructionFiles > 0 ||
      fs.existsSync(copilotHome)
    ) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
