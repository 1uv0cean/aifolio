import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer } from "../privacy.js";
import { listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addMcpCategory,
  addUnique,
  countNonEmptyEntries,
  createEmptySignal,
  getIdeUserDir,
  isNonEmptyRegularFile,
  readJsonSafe,
  walkFilesSafe,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

function extractCursorMcp(filePath: string, signal: ToolScanSignal, seen: Set<string>): void {
  const cfg = readJsonSafe<Record<string, unknown>>(filePath);
  if (!cfg?.mcpServers || typeof cfg.mcpServers !== "object") return;
  for (const name of Object.keys(cfg.mcpServers as Record<string, unknown>)) {
    if (seen.has(name)) continue;
    seen.add(name);
    signal.harness.mcpRegistrations += 1;
    addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
  }
}

export const cursorAdapter: ToolAdapter = {
  id: "cursor",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const seenMcp = new Set<string>();
    const userDir = getIdeUserDir(opts, "Cursor");
    const globalDb = path.join(userDir, "globalStorage", "state.vscdb");
    const workspaceDir = path.join(userDir, "workspaceStorage");

    extractCursorMcp(path.join(opts.homeDir, ".cursor", "mcp.json"), signal, seenMcp);

    for (const projDir of opts.projectDirs) {
      if (isNonEmptyRegularFile(path.join(projDir, ".cursorrules"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, ".cursorrules");
      }
      const mdcCount = countNonEmptyEntries(path.join(projDir, ".cursor", "rules"), {
        allowedExtensions: [".mdc", ".md"],
      });
      if (mdcCount > 0) {
        signal.harness.instructionFiles += mdcCount;
        addUnique(signal.harness.instructionTypes, ".cursor/rules");
      }
      extractCursorMcp(path.join(projDir, ".cursor", "mcp.json"), signal, seenMcp);
    }

    const dbPaths: string[] = [];
    if (fs.existsSync(globalDb)) dbPaths.push(globalDb);
    const walked = walkFilesSafe(workspaceDir, {
      maxDepth: 2,
      maxFiles: 150,
      maxVisitedEntries: 3000,
      minMtimeMs: opts.cutoffMs,
      matchName: (_full, name) => name === "state.vscdb",
    });
    signal.coverage.truncated ||= walked.truncated;
    signal.coverage.skippedUnreadable += walked.skippedUnreadable;
    signal.coverage.skippedSymlinks += walked.skippedSymlinks;
    dbPaths.push(...walked.files.map((f) => f.path));

    let composerKeys = 0;
    let chatKeys = 0;
    let anyDbError = false;
    let unsupportedRuntime = false;

    for (const dbFile of dbPaths) {
      const opened = await openReadOnlySqlite(dbFile, { homeDir: opts.homeDir });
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
        if (tables.has("cursorDiskKV")) {
          const rows = opened.db.queryAll<{ cnt: number }>(
            "SELECT COUNT(*) AS cnt FROM cursorDiskKV WHERE key LIKE 'composerData:%'"
          );
          composerKeys += Number(rows[0]?.cnt ?? 0);
        }
        if (tables.has("ItemTable")) {
          const rows = opened.db.queryAll<{ key: string }>(
            "SELECT key FROM ItemTable WHERE key IN ('workbench.panel.aichat.view.aichat.chatdata', 'composer.composerData', 'aiService.generations')"
          );
          for (const row of rows) {
            if (row.key.includes("composer")) composerKeys += 1;
            else chatKeys += 1;
          }
        }
      } catch {
        anyDbError = true;
        signal.coverage.skippedUnreadable += 1;
      } finally {
        opened.db.close();
      }
    }

    // Strict metadata-only classification: ZERO fabricated toolCalls, tiers, or spectrum!
    signal.sessions = composerKeys + chatKeys;
    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "metadata_only";
      signal.reasonCode = "metadata_only_sqlite";
      if (composerKeys > 0) addUnique(signal.modes, "composer");
      if (chatKeys > 0) addUnique(signal.modes, "chat");
      if (signal.harness.instructionTypes.length > 0) addUnique(signal.modes, "rules");
    } else if (unsupportedRuntime) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "unsupported_runtime";
    } else if (anyDbError) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "locked_or_unreadable";
    } else if (
      signal.harness.instructionFiles > 0 ||
      signal.harness.mcpRegistrations > 0 ||
      fs.existsSync(userDir)
    ) {
      signal.detected = true;
      signal.telemetryLevel = "config_only";
      signal.reasonCode = "no_activity_in_window";
    }

    return signal;
  },
};
