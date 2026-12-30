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

export const geminiCliAdapter: ToolAdapter = {
  id: "gemini-cli",
  name: "Gemini CLI",
  kind: "CLI",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const geminiHome = opts.env.GEMINI_CLI_HOME
      ? path.join(opts.env.GEMINI_CLI_HOME, ".gemini")
      : path.join(opts.homeDir, ".gemini");
    const tmpDir = path.join(geminiHome, "tmp");
    const seenMcp = new Set<string>();

    if (fs.existsSync(path.join(geminiHome, "GEMINI.md"))) {
      signal.harness.instructionFiles += 1;
      addUnique(signal.harness.instructionTypes, "GEMINI.md");
    }

    const skillsCount = countDirEntries(path.join(geminiHome, "skills"));
    if (skillsCount > 0) signal.harness.customSkills += skillsCount;

    const settings = readJsonSafe<Record<string, unknown>>(path.join(geminiHome, "settings.json"));
    if (settings?.mcpServers && typeof settings.mcpServers === "object") {
      for (const name of Object.keys(settings.mcpServers as Record<string, unknown>)) {
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        signal.harness.mcpCount += 1;
        addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
      }
    }

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, "GEMINI.md"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "GEMINI.md");
      }
    }

    const chatFiles = walkFiles(
      tmpDir,
      (fullPath, stat) =>
        fullPath.includes(`${path.sep}chats${path.sep}`) &&
        (fullPath.endsWith(".json") || fullPath.endsWith(".jsonl")) &&
        stat.mtimeMs >= opts.cutoffMs,
      4,
      1000
    );

    if (chatFiles.length === 0 && !fs.existsSync(tmpDir) && signal.harness.instructionFiles === 0) {
      return signal;
    }

    let sawTools = false;

    for (const file of chatFiles) {
      const datesInSession = new Set<string>();
      let messageCount = 0;
      let toolCalls = 0;

      if (file.endsWith(".jsonl")) {
        await streamJsonl(file, (rec) => {
          const d = toDateBucket(rec.timestamp ?? rec.startTime ?? rec.lastUpdated);
          if (d) datesInSession.add(d);
          messageCount += 1;
          if (Array.isArray(rec.toolCalls)) {
            toolCalls += rec.toolCalls.length;
            sawTools = true;
          }
        });
      } else {
        const data = readJsonSafe<Record<string, unknown>>(file);
        if (!data) continue;
        const dStart = toDateBucket(data.startTime ?? data.lastUpdated);
        if (dStart) datesInSession.add(dStart);
        if (Array.isArray(data.messages)) {
          messageCount = data.messages.length;
          for (const msg of data.messages) {
            if (!msg || typeof msg !== "object") continue;
            const m = msg as Record<string, unknown>;
            const md = toDateBucket(m.timestamp);
            if (md) datesInSession.add(md);
            if (Array.isArray(m.toolCalls)) {
              toolCalls += m.toolCalls.length;
              sawTools = true;
            }
          }
        }
      }

      if (messageCount === 0 && datesInSession.size === 0) continue;
      signal.sessions += 1;
      for (const d of datesInSession) {
        signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
      }
      signal.agentic.tasks += 1;
      signal.agentic.totalToolCalls += toolCalls;
      signal.agentic.totalSessionCountForFocus += 1;
      if (messageCount <= 40) signal.agentic.focusedSessions += 1;
      signal.modelTiers.fast += 1;
      signal.spectrum.debug += Math.max(1, Math.round(messageCount / 4));
      if (toolCalls > 0) signal.spectrum.feature += Math.min(toolCalls, 5);
    }

    if (signal.sessions > 0 || signal.harness.instructionFiles > 0 || signal.harness.customSkills > 0) {
      signal.detected = true;
    }

    addUnique(signal.modes, "Search/CLI");
    if (sawTools) addUnique(signal.modes, "Tool Use");

    return signal;
  },
};
