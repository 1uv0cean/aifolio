import { bucketTokenVolume } from "./privacy.js";
import { reduceSubmissionV2 } from "./reducer.js";
import {
  CLI_VERSION,
  METHODOLOGY_VERSION,
  type GitCrossCheck,
  type PayloadV2,
  type ScanCoverage,
  type SubmissionV2,
  type ToolId,
  type ToolSubmission,
  type WindowOption,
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
  scanCoverage?: ScanCoverage;
}

export function buildSubmissionFromSignals(
  signals: ToolScanSignal[],
  opts: ComputePortfolioOptions
): SubmissionV2 {
  const now = opts.now ?? new Date();
  const windowEnd = opts.windowEndIso ?? now.toISOString().slice(0, 10);
  const endMs = Date.parse(`${windowEnd}T00:00:00Z`);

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
    // "all": earliest observed direct date within 366 days, else 365d ago.
    let earliest = new Date(endMs - 364 * 86_400_000).toISOString().slice(0, 10);
    for (const s of signals) {
      for (const d of Object.keys(s.activeDates)) {
        if (d < earliest && d >= new Date(endMs - 365 * 86_400_000).toISOString().slice(0, 10)) {
          earliest = d;
        }
      }
    }
    windowStart = earliest;
  }

  let skippedUnreadable = 0;
  let skippedSymlinks = 0;
  let skippedOversizedLines = 0;
  let skippedArchives = 0;
  let undatedRecords = 0;
  let truncated = false;

  const tools: ToolSubmission[] = signals.map((s) => {
    skippedUnreadable += s.coverage.skippedUnreadable;
    skippedSymlinks += s.coverage.skippedSymlinks;
    skippedOversizedLines += s.coverage.skippedOversizedLines;
    skippedArchives += s.coverage.skippedArchives;
    undatedRecords += s.coverage.undatedRecords;
    if (s.coverage.truncated) truncated = true;

    const dailySessions = Object.entries(s.activeDates)
      .filter(([date, count]) => date >= windowStart && date <= windowEnd && count > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, sessions]) => ({ date, sessions: Math.min(10_000, Math.round(sessions)) }));

    const isDirect = s.telemetryLevel === "direct";
    const totalPromptTokens = s.tokenUsage.inputTokens + s.tokenUsage.cacheReadTokens + s.tokenUsage.cacheCreationTokens;
    const cacheReadRatio =
      isDirect && s.tokenUsage.available && totalPromptTokens > 0
        ? Math.min(1, Math.max(0, Math.round((s.tokenUsage.cacheReadTokens / totalPromptTokens) * 1000) / 1000))
        : null;
    const totalAllTokens = totalPromptTokens + s.tokenUsage.outputTokens;
    const tokenTurns = isDirect && s.tokenUsage.available && totalPromptTokens > 0 ? s.tokenUsage.turns : 0;

    return {
      id: s.id,
      telemetryLevel: s.telemetryLevel,
      detected: s.detected,
      reasonCode: s.reasonCode,
      sessions: isDirect ? dailySessions.reduce((acc, d) => acc + d.sessions, 0) : s.sessions,
      dailySessions: isDirect ? dailySessions : [],
      modes: [...new Set(s.modes)],
      modelTiers: isDirect
        ? {
            frontier: s.modelTiers.frontier,
            balanced: s.modelTiers.balanced,
            fast: s.modelTiers.fast,
            unknown: s.modelTiers.unknown,
            unit: s.modelTiers.unit,
          }
        : { frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" },
      observed: isDirect
        ? {
            available: s.agentic.tasks > 0 || tokenTurns > 0,
            tasks: s.agentic.tasks,
            toolCalls: s.agentic.totalToolCalls,
            planModeTasks: Math.min(s.agentic.planModeTasks, s.agentic.tasks),
            subagentParentTasks: Math.min(s.agentic.subagentParentTasks, s.agentic.tasks),
            childSubagentRuns: s.agentic.childSubagentRuns,
            editTasks: Math.min(s.agentic.editTasks, s.agentic.tasks),
            verifyAttemptedAfterLastEditTasks: Math.min(
              s.agentic.verifyAttemptedAfterLastEditTasks,
              Math.min(s.agentic.editTasks, s.agentic.tasks)
            ),
            verifyPassedAfterLastEditTasks: Math.min(
              s.agentic.verifyPassedAfterLastEditTasks,
              Math.min(s.agentic.verifyAttemptedAfterLastEditTasks, Math.min(s.agentic.editTasks, s.agentic.tasks))
            ),
            verifyUnknownOutcomeTasks: Math.min(
              s.agentic.verifyUnknownOutcomeTasks,
              Math.max(
                0,
                Math.min(s.agentic.verifyAttemptedAfterLastEditTasks, Math.min(s.agentic.editTasks, s.agentic.tasks)) -
                  Math.min(
                    s.agentic.verifyPassedAfterLastEditTasks,
                    Math.min(s.agentic.verifyAttemptedAfterLastEditTasks, Math.min(s.agentic.editTasks, s.agentic.tasks))
                  )
              )
            ),
            tokenTurns,
            cacheReadRatio: tokenTurns > 0 ? cacheReadRatio : null,
            tokenVolumeBucket: opts.showCost && tokenTurns > 0 ? bucketTokenVolume(totalAllTokens) : null,
            spectrumCounts: {
              feature: s.spectrum.feature,
              debug: s.spectrum.debug,
              testVerify: s.spectrum.testVerify,
              refactor: s.spectrum.refactor,
              designReview: s.spectrum.designReview,
              unclassified: s.spectrum.unclassified,
            },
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
      harness: {
        instructionFiles: s.harness.instructionFiles,
        instructionTypes: [...new Set(s.harness.instructionTypes)],
        customSkills: s.harness.customSkills,
        mcpCategories: [...new Set(s.harness.mcpCategories)],
        mcpRegistrations: s.harness.mcpRegistrations,
        hooks: s.harness.hooks,
        plugins: s.harness.plugins,
      },
      ...(s.coverage.skippedArchives > 0 ? { skippedArchives: s.coverage.skippedArchives } : {}),
    };
  });

  const scanCoverage: ScanCoverage = opts.scanCoverage ?? {
    truncated,
    skippedUnreadable,
    skippedSymlinks,
    skippedOversizedLines,
    skippedArchives,
    undatedRecords,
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
    scanCoverage,
    tools,
    ...(opts.gitCrossCheck ? { gitCrossCheck: opts.gitCrossCheck } : {}),
  };
}

export function computePortfolio(
  signals: ToolScanSignal[],
  opts: ComputePortfolioOptions
): PayloadV2 {
  const submission = buildSubmissionFromSignals(signals, opts);
  return reduceSubmissionV2(submission, { excludeTools: opts.excludeTools });
}
