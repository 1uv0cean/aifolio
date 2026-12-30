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

export const windsurfAdapter: ToolAdapter = {
  id: "windsurf",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id);
    const seenMcp = new Set<string>();
    const userDir = getIdeUserDir(opts, "Windsurf");
    const globalDb = path.join(userDir, "globalStorage", "state.vscdb");
    const workspaceDir = path.join(userDir, "workspaceStorage");

    const mcpCfg = readJsonSafe<Record<string, unknown>>(
      path.join(opts.homeDir, ".codeium", "windsurf", "mcp_config.json")
    );
    if (mcpCfg?.mcpServers && typeof mcpCfg.mcpServers === "object") {
      for (const name of Object.keys(mcpCfg.mcpServers as Record<string, unknown>)) {
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        signal.harness.mcpRegistrations += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    for (const projDir of opts.projectDirs) {
      if (isNonEmptyRegularFile(path.join(projDir, ".windsurfrules"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, ".windsurfrules");
      }
      const ruleCount = countNonEmptyEntries(path.join(projDir, ".windsurf", "rules"), {
        allowedExtensions: [".md"],
      });
      if (ruleCount > 0) {
        signal.harness.instructionFiles += ruleCount;
        addUnique(signal.harness.instructionTypes, ".windsurf/rules");
      }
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

    let cascadeKeys = 0;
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
        if (!tables.has("ItemTable")) continue;
        const rows = opened.db.queryAll<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM ItemTable WHERE key LIKE '%cascade%' OR key LIKE '%codeium.chat%'"
        );
        cascadeKeys += Number(rows[0]?.cnt ?? 0);
      } catch {
        anyDbError = true;
        signal.coverage.skippedUnreadable += 1;
      } finally {
        opened.db.close();
      }
    }

    // Strict metadata-only: ZERO fabricated toolCalls, tiers, or spectrum!
    signal.sessions = cascadeKeys;
    if (signal.sessions > 0) {
      signal.detected = true;
      signal.telemetryLevel = "metadata_only";
      signal.reasonCode = "metadata_only_sqlite";
      addUnique(signal.modes, "cascade");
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
