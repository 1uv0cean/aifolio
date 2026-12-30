import { bucketTokenVolume } from "./privacy.js";
import { reduceSubmissionV2 } from "./reducer.js";
import {
  CLI_VERSION,
  METHODOLOGY_VERSION,
  TOOL_CATALOG,
  type GitCrossCheck,
  type PayloadV2,
  type SubmissionV2,
  type ToolId,
  type ToolSubmission,
  type WindowOption,
  type WorkspaceScope,
} from "./schema.js";
import type { ToolScanSignal } from "./adapters/types.js";

export interface ComputePortfolioOptions {
  window: WindowOption;
  showCost?: boolean;
  gitCrossCheck?: GitCrossCheck;
  excludeTools?: readonly ToolId[];
  now?: Date;
  windowStartIso?: string;
  windowEndIso?: string;
  workspaceScope?: WorkspaceScope;
}

export function buildSubmissionFromSignals(
  signals: ToolScanSignal[],
  opts: ComputePortfolioOptions
): SubmissionV2 {
  const now = opts.now ?? new Date();
  const windowEnd = opts.windowEndIso ?? now.toISOString().slice(0, 10);
  const endMs = Date.parse(`${windowEnd}T00:00:00Z`);

  // Apply local exclusion BEFORE computing `all` windowStart so excluded tools cannot shift dates!
  const excludeSet = new Set<ToolId>(opts.excludeTools ?? []);
  const activeSignals = signals.filter((s) => !excludeSet.has(s.id));

  let windowStart: string;
  if (opts.windowStartIso) {
    windowStart = opts.windowStartIso;
  } else if (opts.window === "90d") {
    windowStart = new Date(endMs - 89 * 86_400_000).toISOString().slice(0, 10);
  } else if (opts.window === "180d") {
    windowStart = new Date(endMs - 179 * 86_400_000).toISOString().slice(0, 10);
  } else if (opts.window === "365d") {
    windowStart = new Date(endMs - 364 * 86_400_000).toISOString().slice(0, 10);
  } else {
    let earliest = new Date(endMs - 364 * 86_400_000).toISOString().slice(0, 10);
    const minAllowed = new Date(endMs - 365 * 86_400_000).toISOString().slice(0, 10);
    for (const s of activeSignals) {
      if (s.telemetryLevel !== "direct") continue;
      for (const d of Object.keys(s.activeDates)) {
        if (d < earliest && d >= minAllowed && d <= windowEnd) {
          earliest = d;
        }
      }
    }
    windowStart = earliest;
  }

  const tools: ToolSubmission[] = activeSignals.map((s) => {
    const cap = TOOL_CATALOG[s.id];
    const dailySessions = Object.entries(s.activeDates)
      .filter(([date, count]) => date >= windowStart && date <= windowEnd && count > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, sessions]) => ({ date, sessions: Math.min(10_000, Math.round(sessions)) }));

    const directCount = dailySessions.reduce((acc, d) => acc + d.sessions, 0);
    const isDirect = cap.directCapable && s.telemetryLevel === "direct" && directCount > 0;
    const effectiveLevel = isDirect
      ? "direct"
      : s.telemetryLevel === "direct"
        ? s.detected
          ? "config_only"
          : "absent"
        : s.telemetryLevel;

    const totalPromptTokens = s.tokenUsage.inputTokens + s.tokenUsage.cacheReadTokens + s.tokenUsage.cacheCreationTokens;
    const cacheReadRatio =
      isDirect && s.tokenUsage.available && totalPromptTokens > 0
        ? Math.min(1, Math.max(0, Math.round((s.tokenUsage.cacheReadTokens / totalPromptTokens) * 1000) / 1000))
        : null;
    const totalAllTokens = totalPromptTokens + s.tokenUsage.outputTokens;
    const tokenTurns = isDirect && s.tokenUsage.available && totalPromptTokens > 0 ? s.tokenUsage.turns : 0;

    const boundedTasks = isDirect ? Math.min(s.agentic.tasks, directCount) : 0;
    const boundedToolCalls = isDirect ? s.agentic.totalToolCalls : 0;
    const observedAvailable = isDirect && (boundedTasks > 0 || tokenTurns > 0);
    const boundedEdit = observedAvailable ? Math.min(s.agentic.editTasks, boundedTasks) : 0;
    const boundedVerAtt = observedAvailable ? Math.min(s.agentic.verifyAttemptedAfterLastEditTasks, boundedEdit) : 0;
    const boundedVerPass = observedAvailable ? Math.min(s.agentic.verifyPassedAfterLastEditTasks, boundedVerAtt) : 0;
    const boundedVerUnk = observedAvailable
      ? Math.min(s.agentic.verifyUnknownOutcomeTasks, Math.max(0, boundedVerAtt - boundedVerPass))
      : 0;

    const hasHarness =
      s.harness.instructionFiles > 0 ||
      s.harness.customSkills > 0 ||
      s.harness.mcpRegistrations > 0 ||
      s.harness.hooks > 0 ||
      s.harness.plugins > 0;

    const detected = effectiveLevel !== "absent";

    return {
      id: s.id,
      telemetryLevel: effectiveLevel,
      detected,
      reasonCode: effectiveLevel === "absent" ? "not_installed" : s.reasonCode,
      sessions: isDirect ? directCount : effectiveLevel === "metadata_only" ? s.sessions : 0,
      dailySessions: isDirect ? dailySessions : [],
      modes: detected ? [...new Set(s.modes)] : [],
      modelTiers: isDirect
        ? {
            frontier: s.modelTiers.frontier,
            balanced: s.modelTiers.balanced,
            fast: s.modelTiers.fast,
            unknown: s.modelTiers.unknown,
            unit: s.modelTiers.unit,
          }
        : { frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" },
      observed: observedAvailable
        ? {
            available: true,
            tasks: boundedTasks,
            toolCalls: boundedToolCalls,
            planModeTasks: Math.min(s.agentic.planModeTasks, boundedTasks),
            subagentParentTasks: Math.min(s.agentic.subagentParentTasks, boundedTasks),
            childSubagentRuns: s.agentic.childSubagentRuns,
            editTasks: boundedEdit,
            verifyAttemptedAfterLastEditTasks: boundedVerAtt,
            verifyPassedAfterLastEditTasks: boundedVerPass,
            verifyUnknownOutcomeTasks: boundedVerUnk,
            tokenTurns,
            cacheReadRatio: tokenTurns > 0 ? cacheReadRatio : null,
            tokenVolumeBucket: opts.showCost && tokenTurns > 0 ? bucketTokenVolume(totalAllTokens) : null,
            spectrumCounts:
              boundedToolCalls > 0
                ? {
                    feature: s.spectrum.feature,
                    debug: s.spectrum.debug,
                    testVerify: s.spectrum.testVerify,
                    refactor: s.spectrum.refactor,
                    designReview: s.spectrum.designReview,
                    unclassified: s.spectrum.unclassified,
                  }
                : { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
          }
        : {
            available: false,
            tasks: 0,
            toolCalls: 0,
            planModeTasks: 0,
            subagentParentTasks: 0,
            childSubagentRuns: 0,
            editTasks: 0,
            verifyAttemptedAfterLastEditTasks: 0,
            verifyPassedAfterLastEditTasks: 0,
            verifyUnknownOutcomeTasks: 0,
            tokenTurns: 0,
            cacheReadRatio: null,
            tokenVolumeBucket: null,
            spectrumCounts: {
              feature: 0,
              debug: 0,
              testVerify: 0,
              refactor: 0,
              designReview: 0,
              unclassified: 0,
            },
          },
      harness:
        detected && hasHarness
          ? {
              instructionFiles: s.harness.instructionFiles,
              instructionTypes: [...new Set(s.harness.instructionTypes)],
              customSkills: s.harness.customSkills,
              mcpCategories: [...new Set(s.harness.mcpCategories)],
              mcpRegistrations: s.harness.mcpRegistrations,
              hooks: s.harness.hooks,
              plugins: s.harness.plugins,
            }
          : {
              instructionFiles: 0,
              instructionTypes: [],
              customSkills: 0,
              mcpCategories: [],
              mcpRegistrations: 0,
              hooks: 0,
              plugins: 0,
            },
      coverage: {
        truncated: s.coverage.truncated,
        skippedUnreadable: s.coverage.skippedUnreadable,
        skippedSymlinks: s.coverage.skippedSymlinks,
        skippedOversizedLines: s.coverage.skippedOversizedLines,
        skippedArchives: s.coverage.skippedArchives,
        undatedRecords: s.coverage.undatedRecords,
      },
    };
  });

  const workspaceScope: WorkspaceScope = opts.workspaceScope ?? {
    projectDirsScanned: 0,
    projectDirsCapped: false,
  };

  return {
    schemaVersion: 2,
    methodologyVersion: METHODOLOGY_VERSION,
    cliVersion: CLI_VERSION,
    provenance: "self_reported_local_scan",
    window: opts.window,
    windowStart,
    windowEnd,
    generatedAt: now.toISOString(),
    privacy: {
      promptsIncluded: false,
      sourceCodeIncluded: false,
      repoNamesIncluded: false,
      costAndTokensHidden: !opts.showCost,
      mcpNamesAnonymized: true,
    },
    workspaceScope,
    tools,
    ...(opts.gitCrossCheck ? { gitCrossCheck: opts.gitCrossCheck } : {}),
  };
}

export function computePortfolio(
  signals: ToolScanSignal[],
  opts: ComputePortfolioOptions
): PayloadV2 {
  const submission = buildSubmissionFromSignals(signals, opts);
  return reduceSubmissionV2(submission);
}
