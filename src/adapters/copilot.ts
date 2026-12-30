import fs from "node:fs";
import path from "node:path";
import { listColumns, listTables, openReadOnlySqlite } from "../sqlite.js";
import {
  addUnique,
  countDirEntries,
  createEmptySignal,
  streamJsonl,
  toDateBucket,
  walkFiles,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const copilotAdapter: ToolAdapter = {
  id: "copilot",
  name: "GitHub Copilot",
  kind: "IDE/CLI",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const copilotHome = path.join(opts.homeDir, ".copilot");

    const hooksCount = countDirEntries(path.join(copilotHome, "hooks"));
    if (hooksCount > 0) signal.harness.hooks += hooksCount;

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, ".github", "copilot-instructions.md"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "copilot-instructions.md");
      }
      const extraInst = countDirEntries(path.join(projDir, ".github", "instructions"));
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
    let sawAgent = false;
    let totalCheckpoints = 0;
    let totalSessionFiles = 0;

    for (const dbPath of dbPaths) {
      const db = await openReadOnlySqlite(dbPath);
      if (!db) continue;
      try {
        const tables = listTables(db);
        if (tables.has("sessions")) {
          const cols = listColumns(db, "sessions");
          const selectCols = ["id"];
          if (cols.has("agent_name")) selectCols.push("agent_name");
          if (cols.has("created_at")) selectCols.push("created_at");
          // Strictly metadata columns only — never query summary/prompt/response columns.
          const rows = db.queryAll<Record<string, unknown>>(
            `SELECT ${selectCols.join(", ")} FROM sessions`
          );
          for (const row of rows) {
            const id = String(row.id ?? "");
            if (id && seenSessionIds.has(id)) continue;
            if (row.created_at) {
              const ms = Date.parse(String(row.created_at));
              if (!Number.isNaN(ms) && ms < opts.cutoffMs) continue;
              const date = toDateBucket(row.created_at);
              if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + 1;
            }
            if (id) seenSessionIds.add(id);
            signal.sessions += 1;
            if (row.agent_name) sawAgent = true;
          }
        }

        if (tables.has("turns")) {
          const turnCols = listColumns(db, "turns");
          if (turnCols.has("timestamp")) {
            // Never select user_message or assistant_response.
            const rows = db.queryAll<{ timestamp: string }>("SELECT timestamp FROM turns");
            for (const row of rows) {
              const ms = Date.parse(String(row.timestamp ?? ""));
              if (!Number.isNaN(ms) && ms < opts.cutoffMs) continue;
              const date = toDateBucket(row.timestamp);
              if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + 1;
            }
          }
        }

        if (tables.has("checkpoints")) {
          const cnt = db.queryAll<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM checkpoints");
          totalCheckpoints += Number(cnt[0]?.cnt ?? 0);
        }
        if (tables.has("session_files")) {
          const cnt = db.queryAll<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM session_files");
          totalSessionFiles += Number(cnt[0]?.cnt ?? 0);
        }
      } catch {
        // Ignore schema mismatches gracefully.
      } finally {
        db.close();
      }
    }

    // Also inspect Copilot CLI session-state JSONL event logs (event types + timestamps only).
    const eventFiles = walkFiles(
      path.join(copilotHome, "session-state"),
      (fullPath, stat) => path.basename(fullPath) === "events.jsonl" && stat.mtimeMs >= opts.cutoffMs,
      3,
      1000
    );

    for (const file of eventFiles) {
      let eventsInSession = 0;
      const datesInSession = new Set<string>();
      await streamJsonl(file, (rec) => {
        const d = toDateBucket(rec.timestamp);
        if (d) datesInSession.add(d);
        eventsInSession += 1;
      });
      if (eventsInSession === 0) continue;
      signal.sessions += 1;
      for (const d of datesInSession) {
        signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
      }
      signal.agentic.totalToolCalls += Math.min(eventsInSession, 30);
    }

    if (
      signal.sessions > 0 ||
      dbPaths.length > 0 ||
      signal.harness.hooks > 0 ||
      signal.harness.instructionFiles > 0 ||
      fs.existsSync(copilotHome)
    ) {
      signal.detected = true;
    }

    if (signal.sessions > 0) {
      signal.agentic.tasks += signal.sessions;
      signal.agentic.totalToolCalls += totalCheckpoints + totalSessionFiles;
      signal.modelTiers.balanced += signal.sessions;
      signal.spectrum.feature += Math.max(1, Math.round(signal.sessions * 0.55));
      signal.spectrum.debug += Math.max(0, Math.round(signal.sessions * 0.3));
      signal.spectrum.designReview += Math.max(0, Math.round(signal.sessions * 0.15));
      addUnique(signal.modes, "Chat DB");
      if (sawAgent) addUnique(signal.modes, "Agent");
      if (eventFiles.length > 0) addUnique(signal.modes, "CLI");
      signal.note = "Metadata columns only (no message text read)";
    }

    return signal;
  },
};
