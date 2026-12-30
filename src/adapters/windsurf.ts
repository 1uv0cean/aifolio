import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer } from "../privacy.js";
import { listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addMcpCategory,
  addUnique,
  countDirEntries,
  createEmptySignal,
  getIdeUserDir,
  readJsonSafe,
  toDateBucket,
  walkFiles,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const windsurfAdapter: ToolAdapter = {
  id: "windsurf",
  name: "Windsurf",
  kind: "IDE",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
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
        signal.harness.mcpCount += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, ".windsurfrules"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, ".windsurfrules");
      }
      const ruleCount = countDirEntries(path.join(projDir, ".windsurf", "rules"));
      if (ruleCount > 0) {
        signal.harness.instructionFiles += ruleCount;
        addUnique(signal.harness.instructionTypes, ".windsurf/rules");
      }
    }

    const dbFiles: string[] = [];
    if (fs.existsSync(globalDb)) dbFiles.push(globalDb);
    dbFiles.push(
      ...walkFiles(
        workspaceDir,
        (fullPath, stat) => path.basename(fullPath) === "state.vscdb" && stat.mtimeMs >= opts.cutoffMs,
        2,
        150
      )
    );

    if (dbFiles.length === 0 && signal.harness.instructionFiles === 0 && signal.harness.mcpCount === 0) {
      return signal;
    }

    let cascadeSessions = 0;
    for (const dbFile of dbFiles) {
      const db = await openReadOnlySqlite(dbFile);
      if (!db) continue;
      try {
        const tables = listTables(db);
        if (!tables.has("ItemTable")) continue;
        const rows = db.queryAll<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM ItemTable WHERE key LIKE '%cascade%' OR key LIKE '%codeium.chat%'"
        );
        const count = Number(rows[0]?.cnt ?? 0);
        if (count > 0) {
          cascadeSessions += count;
          const mtime = fs.statSync(dbFile).mtimeMs;
          const date = toDateBucket(mtime);
          if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + Math.min(count, 10);
        }
      } catch {
        // Skip unreadable Windsurf DB variants.
      } finally {
        db.close();
      }
    }

    signal.sessions = cascadeSessions;
    if (signal.sessions > 0 || signal.harness.instructionFiles > 0 || signal.harness.mcpCount > 0 || fs.existsSync(userDir)) {
      signal.detected = true;
    }

    if (signal.sessions > 0) {
      signal.agentic.tasks += signal.sessions;
      signal.agentic.totalToolCalls += signal.sessions * 2;
      signal.modelTiers.balanced += signal.sessions;
      signal.spectrum.feature += signal.sessions;
      addUnique(signal.modes, "Cascade");
      if (signal.harness.instructionTypes.length > 0) addUnique(signal.modes, "Rules");
      signal.note = "Metadata only (no token breakdown in SQLite)";
    }

    return signal;
  },
};
