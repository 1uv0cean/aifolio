import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  countDirEntries,
  createEmptySignal,
  readJsonSafe,
  runWithConcurrency,
  streamJsonl,
  toDateBucket,
  walkFiles,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

function extractMcpServers(obj: unknown, signal: ToolScanSignal, seenNames: Set<string>): void {
  if (!obj || typeof obj !== "object") return;
  const record = obj as Record<string, unknown>;
  const servers = record.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return;
  for (const name of Object.keys(servers as Record<string, unknown>)) {
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    signal.harness.mcpCount += 1;
    addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
  }
}

export const claudeCodeAdapter: ToolAdapter = {
  id: "claude-code",
  name: "Claude Code",
  kind: "CLI",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const claudeDir = path.join(opts.homeDir, ".claude");
    const projectsDir = path.join(claudeDir, "projects");
    const seenMcpNames = new Set<string>();
    const sessionDates = new Set<string>();

    // Global harness inspection (existence & counts only).
    if (fs.existsSync(path.join(claudeDir, "CLAUDE.md"))) {
      signal.harness.instructionFiles += 1;
      addUnique(signal.harness.instructionTypes, "CLAUDE.md");
    }

    const skillsCount = countDirEntries(path.join(claudeDir, "skills"));
    if (skillsCount > 0) signal.harness.customSkills += skillsCount;

    const settings = readJsonSafe<Record<string, unknown>>(path.join(claudeDir, "settings.json"));
    if (settings) {
      if (settings.hooks && typeof settings.hooks === "object") {
        signal.harness.hooks += Object.keys(settings.hooks as Record<string, unknown>).length;
      }
      if (settings.enabledPlugins && typeof settings.enabledPlugins === "object") {
        const enabled = Object.values(settings.enabledPlugins as Record<string, unknown>).filter(Boolean).length;
        signal.harness.plugins += enabled;
      }
    }

    const globalClaudeJson = readJsonSafe<Record<string, unknown>>(path.join(opts.homeDir, ".claude.json"));
    if (globalClaudeJson) {
      extractMcpServers(globalClaudeJson, signal, seenMcpNames);
      if (globalClaudeJson.projects && typeof globalClaudeJson.projects === "object") {
        for (const projCfg of Object.values(globalClaudeJson.projects as Record<string, unknown>)) {
          extractMcpServers(projCfg, signal, seenMcpNames);
        }
      }
    }

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, "CLAUDE.md"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "CLAUDE.md");
      }
      const mcpJson = readJsonSafe<Record<string, unknown>>(path.join(projDir, ".mcp.json"));
      if (mcpJson) extractMcpServers(mcpJson, signal, seenMcpNames);
      const projSkills = countDirEntries(path.join(projDir, ".claude", "skills"));
      if (projSkills > 0) signal.harness.customSkills += projSkills;
      const projSettings = readJsonSafe<Record<string, unknown>>(path.join(projDir, ".claude", "settings.json"));
      if (projSettings?.hooks && typeof projSettings.hooks === "object") {
        signal.harness.hooks += Object.keys(projSettings.hooks as Record<string, unknown>).length;
      }
    }

    // Stream JSONL transcripts within cutoff window.
    const jsonlFiles = walkFiles(
      projectsDir,
      (fullPath, stat) => fullPath.endsWith(".jsonl") && stat.mtimeMs >= opts.cutoffMs,
      3,
      1500
    );

    if (jsonlFiles.length === 0 && !fs.existsSync(claudeDir)) {
      return signal;
    }

    const modeFlags = {
      agentic: false,
      plan: false,
      mcp: false,
      subagent: false,
    };

    let hookEventsSeen = 0;

    const claudeLineFilter = (line: string): boolean =>
      line.includes('"assistant"') ||
      line.includes('"attachment"') ||
      line.includes('"permissionMode"');

    await runWithConcurrency(jsonlFiles, 6, async (file) => {
      const isSubagentFile = file.includes(`${path.sep}subagents${path.sep}`);
      let hasSessionActivity = false;
      let assistantTurns = 0;
      let toolCallsInSession = 0;
      let usedPlan = false;
      let usedSubagent = isSubagentFile;
      let usedEdit = false;
      let usedVerifyAfterEdit = false;
      let localHookEvents = 0;
      let localInput = 0;
      let localCacheRead = 0;
      let localCacheCreate = 0;
      let localOutput = 0;
      let localTokensAvailable = false;
      const localTiers = { frontier: 0, balanced: 0, fast: 0 };
      const localSpectrum = { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0 };
      const localMcpServers: string[] = [];
      const localModes = { agentic: false, plan: false, mcp: false, subagent: isSubagentFile };
      const seenMessageIds = new Set<string>();
      const datesInSession = new Set<string>();

      await streamJsonl(
        file,
        (rec) => {
          const tsBucket = toDateBucket(rec.timestamp);
          if (tsBucket) {
            const ms = Date.parse(`${tsBucket}T00:00:00Z`);
            if (ms < opts.cutoffMs - 86_400_000) return;
            datesInSession.add(tsBucket);
          }

          if (rec.permissionMode === "plan") {
            usedPlan = true;
            localModes.plan = true;
          }

          const recType = typeof rec.type === "string" ? rec.type : "";
          if (recType === "attachment") {
            const att = rec.attachment as Record<string, unknown> | undefined;
            if (att?.hookEvent) localHookEvents += 1;
            return;
          }

          if (recType === "assistant" && rec.message && typeof rec.message === "object") {
            hasSessionActivity = true;
            const msg = rec.message as Record<string, unknown>;
            const msgId = typeof msg.id === "string" ? msg.id : "";
            const isNewMsg = !msgId || !seenMessageIds.has(msgId);
            if (msgId) seenMessageIds.add(msgId);

            if (isNewMsg) {
              assistantTurns += 1;
              if (typeof msg.model === "string") {
                localTiers[classifyModelTier(msg.model)] += 1;
              }
              if (msg.usage && typeof msg.usage === "object") {
                const u = msg.usage as Record<string, unknown>;
                const inp = Number(u.input_tokens) || 0;
                const cacheRead = Number(u.cache_read_input_tokens) || 0;
                const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
                const out = Number(u.output_tokens) || 0;
                if (inp + cacheRead + cacheCreate + out > 0) {
                  localTokensAvailable = true;
                  localInput += inp;
                  localCacheRead += cacheRead;
                  localCacheCreate += cacheCreate;
                  localOutput += out;
                }
              }
            }

            if (Array.isArray(msg.content)) {
              for (const block of msg.content) {
                if (!block || typeof block !== "object") continue;
                const b = block as Record<string, unknown>;
                if (b.type !== "tool_use" || typeof b.name !== "string") continue;

                toolCallsInSession += 1;
                localModes.agentic = true;
                const toolName = b.name;
                const lower = toolName.toLowerCase();

                if (toolName.startsWith("mcp__")) {
                  localModes.mcp = true;
                  const segs = toolName.split("__");
                  if (segs[1]) localMcpServers.push(segs[1]);
                }

                if (/(plan|enterplanmode|exitplanmode)/.test(lower)) {
                  usedPlan = true;
                  localModes.plan = true;
                  localSpectrum.designReview += 1;
                } else if (/(task|agent|subagent|invokesubagent)/.test(lower)) {
                  usedSubagent = true;
                  localModes.subagent = true;
                  localSpectrum.designReview += 1;
                } else if (/(write|edit|multiedit|notebookedit|patch)/.test(lower)) {
                  usedEdit = true;
                  localSpectrum.feature += 1;
                } else if (/(read|glob|grep|ls|search)/.test(lower)) {
                  localSpectrum.debug += 1;
                } else if (/(bash|shell|terminal|powershell|exec)/.test(lower)) {
                  const inp = (b.input && typeof b.input === "object"
                    ? (b.input as Record<string, unknown>)
                    : {}) as Record<string, unknown>;
                  const rawCmd = typeof inp.command === "string" ? inp.command : "";
                  const cat = classifyShellCommand(rawCmd);
                  if (cat === "test" || cat === "build" || cat === "lint") {
                    localSpectrum.testVerify += 1;
                    if (usedEdit) usedVerifyAfterEdit = true;
                  } else if (cat === "debug") {
                    localSpectrum.debug += 1;
                  } else if (cat === "git") {
                    localSpectrum.refactor += 1;
                  } else {
                    localSpectrum.feature += 1;
                  }
                } else {
                  localSpectrum.designReview += 1;
                }
              }
            }
          }
        },
        (tsHint) => {
          const tsBucket = toDateBucket(tsHint);
          if (tsBucket) datesInSession.add(tsBucket);
          hasSessionActivity = true;
        },
        claudeLineFilter
      );

      // Merge synchronously after streaming finishes.
      hookEventsSeen += localHookEvents;
      if (localModes.agentic) modeFlags.agentic = true;
      if (localModes.plan) modeFlags.plan = true;
      if (localModes.mcp) modeFlags.mcp = true;
      if (localModes.subagent) modeFlags.subagent = true;

      for (const srv of localMcpServers) {
        const runtimeKey = `runtime:${srv}`;
        if (!seenMcpNames.has(srv) && !seenMcpNames.has(runtimeKey)) {
          seenMcpNames.add(runtimeKey);
          signal.harness.mcpCount += 1;
          addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(srv));
        }
      }

      if (!hasSessionActivity) return;

      signal.modelTiers.frontier += localTiers.frontier;
      signal.modelTiers.balanced += localTiers.balanced;
      signal.modelTiers.fast += localTiers.fast;

      if (localTokensAvailable) {
        signal.tokenUsage.available = true;
        signal.tokenUsage.inputTokens += localInput;
        signal.tokenUsage.cacheReadTokens += localCacheRead;
        signal.tokenUsage.cacheCreationTokens += localCacheCreate;
        signal.tokenUsage.outputTokens += localOutput;
      }

      signal.spectrum.feature += localSpectrum.feature;
      signal.spectrum.debug += localSpectrum.debug;
      signal.spectrum.testVerify += localSpectrum.testVerify;
      signal.spectrum.refactor += localSpectrum.refactor;
      signal.spectrum.designReview += localSpectrum.designReview;
      signal.agentic.totalToolCalls += toolCallsInSession;

      // Subagent JSONL files contribute metrics & subagent count without inflating top-level sessions.
      if (isSubagentFile) {
        signal.agentic.subagentTasks += 1;
        return;
      }

      signal.sessions += 1;
      for (const d of datesInSession) {
        sessionDates.add(d);
        signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
      }

      if (toolCallsInSession > 0 || assistantTurns > 0) {
        signal.agentic.tasks += 1;
        if (usedPlan) signal.agentic.planModeTasks += 1;
        if (usedSubagent) signal.agentic.subagentTasks += 1;
        if (usedEdit) {
          signal.agentic.editTasks += 1;
          if (usedVerifyAfterEdit) signal.agentic.verifyAfterEditTasks += 1;
        }
      }

      signal.agentic.totalSessionCountForFocus += 1;
      if (assistantTurns > 0 && assistantTurns <= 45) {
        signal.agentic.focusedSessions += 1;
      }
    });

    if (signal.sessions > 0 || signal.harness.instructionFiles > 0 || signal.harness.customSkills > 0 || signal.harness.hooks > 0) {
      signal.detected = true;
    }

    if (signal.harness.hooks === 0 && hookEventsSeen > 0) {
      signal.harness.hooks = 1;
    }

    if (modeFlags.agentic) addUnique(signal.modes, "Agentic");
    if (modeFlags.plan) addUnique(signal.modes, "Plan");
    if (modeFlags.mcp) addUnique(signal.modes, "MCP");
    if (modeFlags.subagent) addUnique(signal.modes, "Subagent");

    return signal;
  },
};
