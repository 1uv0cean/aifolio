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

function extractCursorMcp(filePath: string, signal: ToolScanSignal, seen: Set<string>): void {
  const cfg = readJsonSafe<Record<string, unknown>>(filePath);
  if (!cfg?.mcpServers || typeof cfg.mcpServers !== "object") return;
  for (const name of Object.keys(cfg.mcpServers as Record<string, unknown>)) {
    if (seen.has(name)) continue;
    seen.add(name);
    signal.harness.mcpCount += 1;
    addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
  }
}

export const cursorAdapter: ToolAdapter = {
  id: "cursor",
  name: "Cursor",
  kind: "IDE",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const seenMcp = new Set<string>();
    const userDir = getIdeUserDir(opts, "Cursor");
    const globalDb = path.join(userDir, "globalStorage", "state.vscdb");
    const workspaceDir = path.join(userDir, "workspaceStorage");

    extractCursorMcp(path.join(opts.homeDir, ".cursor", "mcp.json"), signal, seenMcp);

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, ".cursorrules"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, ".cursorrules");
      }
      const mdcCount = countDirEntries(path.join(projDir, ".cursor", "rules"));
      if (mdcCount > 0) {
        signal.harness.instructionFiles += mdcCount;
        addUnique(signal.harness.instructionTypes, ".cursor/rules");
      }
      extractCursorMcp(path.join(projDir, ".cursor", "mcp.json"), signal, seenMcp);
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

    let composerSessions = 0;
    let chatSessions = 0;

    for (const dbFile of dbFiles) {
      const db = await openReadOnlySqlite(dbFile);
      if (!db) continue;
      try {
        const tables = listTables(db);
        const statMtime = (() => {
          try {
            return fs.statSync(dbFile).mtimeMs;
          } catch {
            return Date.now();
          }
        })();

        if (tables.has("cursorDiskKV")) {
          // Only read key names and count — never store raw composer text.
          const rows = db.queryAll<{ cnt: number }>(
            "SELECT COUNT(*) AS cnt FROM cursorDiskKV WHERE key LIKE 'composerData:%'"
          );
          const count = Number(rows[0]?.cnt ?? 0);
          if (count > 0) {
            composerSessions += count;
            const date = toDateBucket(statMtime);
            if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + Math.min(count, 10);
          }
        }

        if (tables.has("ItemTable")) {
          const rows = db.queryAll<{ key: string }>(
            "SELECT key FROM ItemTable WHERE key IN ('workbench.panel.aichat.view.aichat.chatdata', 'composer.composerData', 'aiService.generations')"
          );
          for (const row of rows) {
            if (row.key.includes("composer")) composerSessions += 1;
            else chatSessions += 1;
            const date = toDateBucket(statMtime);
            if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + 1;
          }
        }
      } catch {
        // Skip unreadable Cursor DB schema variants.
      } finally {
        db.close();
      }
    }

    signal.sessions = composerSessions + chatSessions;
    if (signal.sessions > 0 || signal.harness.instructionFiles > 0 || signal.harness.mcpCount > 0 || fs.existsSync(userDir)) {
      signal.detected = true;
    }

    if (composerSessions > 0) {
      addUnique(signal.modes, "Composer");
      signal.spectrum.feature += composerSessions;
    }
    if (signal.harness.instructionTypes.length > 0) addUnique(signal.modes, "Rules");
    if (chatSessions > 0) {
      addUnique(signal.modes, "Chat");
      signal.spectrum.debug += chatSessions;
    }
    if (signal.sessions > 0) {
      signal.agentic.tasks += signal.sessions;
      signal.agentic.totalToolCalls += composerSessions * 3 + chatSessions;
      signal.modelTiers.balanced += signal.sessions;
      signal.note = "Metadata only (no token breakdown in SQLite)";
    }

    return signal;
  },
};
