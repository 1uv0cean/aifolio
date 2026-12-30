import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  countDirEntries,
  createEmptySignal,
  readJsonSafe,
  streamJsonl,
  toDateBucket,
  walkFiles,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

export const antigravityAdapter: ToolAdapter = {
  id: "antigravity",
  name: "Antigravity",
  kind: "IDE",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const agyDir = path.join(opts.homeDir, ".gemini", "antigravity");
    const orcaAgySessions = path.join(opts.appDataDir, "orca", "agy-sessions");
    const seenMcp = new Set<string>();

    const mcpCfg = readJsonSafe<Record<string, unknown>>(path.join(agyDir, "mcp_config.json"));
    if (mcpCfg?.mcpServers && typeof mcpCfg.mcpServers === "object") {
      for (const name of Object.keys(mcpCfg.mcpServers as Record<string, unknown>)) {
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        signal.harness.mcpCount += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    const agentSkills = countDirEntries(path.join(opts.homeDir, ".agents", "skills"));
    const agySkills = countDirEntries(path.join(opts.homeDir, ".gemini", "config", "skills"));
    signal.harness.customSkills += agentSkills + agySkills;

    for (const projDir of opts.projectDirs) {
      const localSkills = countDirEntries(path.join(projDir, ".agents", "skills"));
      if (localSkills > 0) signal.harness.customSkills += localSkills;
    }

    // Count Orca-hosted Antigravity transcripts (event types + timestamps only).
    const transcriptFiles = walkFiles(
      orcaAgySessions,
      (fullPath, stat) => path.basename(fullPath) === "transcript.jsonl" && stat.mtimeMs >= opts.cutoffMs,
      6,
      1000
    );

    let sawSubagent = false;
    let sawToolEvents = false;
    const seenSessions = new Set<string>();

    for (const file of transcriptFiles) {
      const datesInSession = new Set<string>();
      let eventCount = 0;
      let toolCount = 0;
      let subagentUsed = false;

      await streamJsonl(file, (rec) => {
        const d = toDateBucket(rec.created_at ?? rec.timestamp);
        if (d) {
          const ms = Date.parse(`${d}T00:00:00Z`);
          if (ms < opts.cutoffMs - 86_400_000) return;
          datesInSession.add(d);
        }
        eventCount += 1;
        const t = typeof rec.type === "string" ? rec.type.toUpperCase() : "";
        if (t.includes("TOOL") || t.includes("CALL")) {
          toolCount += 1;
          sawToolEvents = true;
        }
        if (t.includes("SUBAGENT") || t.includes("WORKFLOW")) {
          subagentUsed = true;
          sawSubagent = true;
        }
      });

      if (eventCount === 0) continue;
      seenSessions.add(path.dirname(file));
      signal.sessions += 1;
      for (const d of datesInSession) {
        signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
      }
      signal.agentic.tasks += 1;
      signal.agentic.totalToolCalls += toolCount;
      if (subagentUsed) signal.agentic.subagentTasks += 1;
      signal.agentic.totalSessionCountForFocus += 1;
      if (eventCount <= 60) signal.agentic.focusedSessions += 1;
      signal.modelTiers.balanced += 1;
      signal.spectrum.designReview += 1;
      if (toolCount > 0) signal.spectrum.feature += Math.min(toolCount, 4);
    }

    // Also count standalone ~/.gemini/antigravity/brain/<id> folders.
    const brainDir = path.join(agyDir, "brain");
    if (fs.existsSync(brainDir)) {
      try {
        for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const full = path.join(brainDir, entry.name);
          const stat = fs.statSync(full);
          if (stat.mtimeMs < opts.cutoffMs) continue;
          signal.sessions += 1;
          const d = toDateBucket(stat.mtimeMs);
          if (d) signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
          signal.modelTiers.balanced += 1;
          signal.spectrum.designReview += 1;
        }
      } catch {
        // Ignore unreadable brain dir.
      }
    }

    if (signal.sessions > 0 || fs.existsSync(agyDir) || signal.harness.mcpCount > 0) {
      signal.detected = true;
    }

    if (signal.sessions > 0) {
      addUnique(signal.modes, "Workflows");
      if (sawSubagent) addUnique(signal.modes, "Subagent");
      if (sawToolEvents) addUnique(signal.modes, "Tool Use");
    }

    return signal;
  },
};
