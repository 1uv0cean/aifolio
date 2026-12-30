import fs from "node:fs";
import path from "node:path";
import { categorizeMcpServer, classifyModelTier, classifyShellCommand } from "../privacy.js";
import {
  addMcpCategory,
  addUnique,
  createEmptySignal,
  runWithConcurrency,
  streamJsonl,
  toDateBucket,
  walkFiles,
  type AdapterScanOptions,
  type ToolAdapter,
  type ToolScanSignal,
} from "./types.js";

function parseTomlMcpServers(tomlPath: string, signal: ToolScanSignal, seen: Set<string>): void {
  try {
    if (!fs.existsSync(tomlPath)) return;
    const content = fs.readFileSync(tomlPath, "utf8");
    const re = /^\s*\[mcp_servers\.([^\].\s"]+|"[^"]+")/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const name = m[1].replace(/^"|"$/g, "");
      if (seen.has(name)) continue;
      seen.add(name);
      signal.harness.mcpCount += 1;
      addMcpCategory(signal.harness.mcpCategories, categorizeMcpServer(name));
    }
  } catch {
    // Ignore unreadable config.toml.
  }
}

export const codexAdapter: ToolAdapter = {
  id: "codex",
  name: "Codex CLI",
  kind: "CLI",

  async scan(opts: AdapterScanOptions): Promise<ToolScanSignal> {
    const signal = createEmptySignal(this.id, this.name, this.kind);
    const codexDir = path.join(opts.homeDir, ".codex");
    const sessionsDir = path.join(codexDir, "sessions");
    const seenMcp = new Set<string>();

    if (fs.existsSync(path.join(codexDir, "AGENTS.md"))) {
      signal.harness.instructionFiles += 1;
      addUnique(signal.harness.instructionTypes, "AGENTS.md");
    }
    parseTomlMcpServers(path.join(codexDir, "config.toml"), signal, seenMcp);

    for (const projDir of opts.projectDirs) {
      if (fs.existsSync(path.join(projDir, "AGENTS.md"))) {
        signal.harness.instructionFiles += 1;
        addUnique(signal.harness.instructionTypes, "AGENTS.md");
      }
    }

    const sessionFiles = walkFiles(
      sessionsDir,
      (fullPath, stat) =>
        (fullPath.endsWith(".jsonl") || fullPath.endsWith(".zst")) && stat.mtimeMs >= opts.cutoffMs,
      5,
      1500
    );

    if (sessionFiles.length === 0 && !fs.existsSync(codexDir)) return signal;

    let sawMultiAgent = false;
    let sawPatchOrTool = false;

    const codexLineFilter = (line: string): boolean =>
      line.includes('"session_meta"') ||
      line.includes('"token_count"') ||
      line.includes('"collaboration_mode"') ||
      line.includes('"function_call"') ||
      line.includes('"custom_tool_call"') ||
      line.includes('"local_shell_call"') ||
      line.includes('"task_started"') ||
      line.includes('"user_message"');

    await runWithConcurrency(sessionFiles, 6, async (file) => {
      if (file.endsWith(".zst")) {
        // Count compressed rollout archives safely without invoking external decoders.
        signal.sessions += 1;
        signal.modelTiers.balanced += 1;
        try {
          const stat = fs.statSync(file);
          const date = toDateBucket(stat.mtimeMs);
          if (date) signal.activeDates[date] = (signal.activeDates[date] ?? 0) + 1;
        } catch {
          // Ignore stat error.
        }
        return;
      }

      let active = false;
      let toolCalls = 0;
      let usedEdit = false;
      let usedVerify = false;
      let usedPlan = false;
      let usedMulti = false;
      let sawModelInSession = false;
      let maxInput = 0;
      let maxCached = 0;
      let maxOutput = 0;
      let turnCount = 0;
      const localTiers = { frontier: 0, balanced: 0, fast: 0 };
      const localSpectrum = { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0 };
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

          const type = typeof rec.type === "string" ? rec.type : "";
          const payload = (rec.payload && typeof rec.payload === "object"
            ? rec.payload
            : {}) as Record<string, unknown>;

          if (type === "session_meta") {
            active = true;
            if (payload.multi_agent_version) {
              usedMulti = true;
              sawMultiAgent = true;
            }
            if (typeof payload.model === "string") {
              localTiers[classifyModelTier(payload.model)] += 1;
              sawModelInSession = true;
            }
          } else if (type === "event_msg") {
            active = true;
            const evType = typeof payload.type === "string" ? payload.type : "";
            if (evType === "task_started" || evType === "user_message") {
              turnCount += 1;
            }
            if (typeof payload.collaboration_mode_kind === "string" && /plan/i.test(payload.collaboration_mode_kind)) {
              usedPlan = true;
            }
            if (evType === "token_count" && payload.info && typeof payload.info === "object") {
              const info = payload.info as Record<string, unknown>;
              const usage = (info.total_token_usage ?? info.last_token_usage) as Record<string, unknown> | undefined;
              if (usage) {
                const inp = Number(usage.input_tokens) || 0;
                const cached = Number(usage.cached_input_tokens) || 0;
                const out = Number(usage.output_tokens) || 0;
                if (inp > maxInput) maxInput = inp;
                if (cached > maxCached) maxCached = cached;
                if (out > maxOutput) maxOutput = out;
              }
            }
          } else if (type === "response_item") {
            active = true;
            const pType = typeof payload.type === "string" ? payload.type : "";
            if (pType === "function_call" || pType === "custom_tool_call" || pType === "local_shell_call") {
              toolCalls += 1;
              sawPatchOrTool = true;
              const name = typeof payload.name === "string" ? payload.name.toLowerCase() : "";
              if (/patch|edit|write/.test(name)) {
                usedEdit = true;
                localSpectrum.feature += 1;
              } else if (/shell|exec|bash|command/.test(name)) {
                const argsStr = typeof payload.arguments === "string" ? payload.arguments : "";
                const cat = classifyShellCommand(argsStr);
                if (cat === "test" || cat === "build" || cat === "lint") {
                  localSpectrum.testVerify += 1;
                  if (usedEdit) usedVerify = true;
                } else if (cat === "debug") {
                  localSpectrum.debug += 1;
                } else {
                  localSpectrum.refactor += 1;
                }
              } else {
                localSpectrum.designReview += 1;
              }
            }
          }
        },
        (tsHint) => {
          const d = toDateBucket(tsHint);
          if (d) datesInSession.add(d);
          active = true;
        },
        codexLineFilter
      );

      if (!active) return;
      signal.sessions += 1;
      for (const d of datesInSession) {
        signal.activeDates[d] = (signal.activeDates[d] ?? 0) + 1;
      }

      if (maxInput + maxCached + maxOutput > 0) {
        signal.tokenUsage.available = true;
        // Codex total_token_usage.input_tokens includes cached_input_tokens.
        const uncached = Math.max(0, maxInput - maxCached);
        signal.tokenUsage.inputTokens += uncached;
        signal.tokenUsage.cacheReadTokens += maxCached;
        signal.tokenUsage.outputTokens += maxOutput;
      }

      signal.spectrum.feature += localSpectrum.feature;
      signal.spectrum.debug += localSpectrum.debug;
      signal.spectrum.testVerify += localSpectrum.testVerify;
      signal.spectrum.refactor += localSpectrum.refactor;
      signal.spectrum.designReview += localSpectrum.designReview;

      signal.agentic.tasks += 1;
      signal.agentic.totalToolCalls += toolCalls;
      if (usedPlan) signal.agentic.planModeTasks += 1;
      if (usedMulti) signal.agentic.subagentTasks += 1;
      if (usedEdit) {
        signal.agentic.editTasks += 1;
        if (usedVerify) signal.agentic.verifyAfterEditTasks += 1;
      }
      signal.agentic.totalSessionCountForFocus += 1;
      if (turnCount <= 30) signal.agentic.focusedSessions += 1;

      if (sawModelInSession) {
        signal.modelTiers.frontier += localTiers.frontier;
        signal.modelTiers.balanced += localTiers.balanced;
        signal.modelTiers.fast += localTiers.fast;
      } else {
        signal.modelTiers.balanced += 1;
      }
    });

    if (signal.sessions > 0 || signal.harness.instructionFiles > 0 || signal.harness.mcpCount > 0) {
      signal.detected = true;
    }

    if (sawPatchOrTool) addUnique(signal.modes, "Patch");
    if (sawMultiAgent) addUnique(signal.modes, "Multi-Agent");
    if (signal.sessions > 0 && signal.modes.length === 0) addUnique(signal.modes, "Chat/Review");

    return signal;
  },
};
