import { assertPrivacyClean, computeIntegrityHash } from "./privacy.js";
import {
  CLI_VERSION,
  PayloadV1Schema,
  SCHEMA_VERSION,
  type ActivityBucket,
  type ArchetypeId,
  type GitCrossCheck,
  type McpCategory,
  type PayloadV1,
  type WindowOption,
} from "./schema.js";
import type { ToolScanSignal } from "./adapters/types.js";

function clamp(n: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatTokenBucket(total: number): string {
  if (total >= 1_000_000_000) return `${(total / 1_000_000_000).toFixed(1)}B+`;
  if (total >= 100_000_000) return `${Math.round(total / 100_000_000) * 100}M+`;
  if (total >= 10_000_000) return `${Math.round(total / 10_000_000) * 10}M+`;
  if (total >= 1_000_000) return `${Math.round(total / 1_000_000)}M+`;
  if (total >= 100_000) return `${Math.round(total / 100_000) * 100}K+`;
  return "<100K";
}

function buildHeatmapBuckets(
  dailyCounts: Record<string, number>,
  now = new Date()
): { buckets: ActivityBucket[]; activeDays: number; streakDays: number; longestStreak: number; sixMonthDelta: number } {
  const totalDays = 26 * 7; // 182 days
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const counts: Array<{ date: string; sessions: number }> = [];

  for (let i = totalDays - 1; i >= 0; i--) {
    const d = new Date(todayUtc - i * 86_400_000).toISOString().slice(0, 10);
    counts.push({ date: d, sessions: dailyCounts[d] ?? 0 });
  }

  const nonZero = counts.map((c) => c.sessions).filter((n) => n > 0).sort((a, b) => a - b);
  const p25 = nonZero[Math.floor(nonZero.length * 0.25)] ?? 1;
  const p50 = nonZero[Math.floor(nonZero.length * 0.5)] ?? 2;
  const p80 = nonZero[Math.floor(nonZero.length * 0.8)] ?? 4;

  const buckets: ActivityBucket[] = counts.map(({ date, sessions }) => {
    let level = 0;
    if (sessions > 0) {
      if (sessions <= p25) level = 1;
      else if (sessions <= p50) level = 2;
      else if (sessions <= p80) level = 3;
      else level = 4;
    }
    return { date, level, sessions };
  });

  const activeDays = counts.filter((c) => c.sessions > 0).length;

  let longestStreak = 0;
  let running = 0;
  for (const c of counts) {
    if (c.sessions > 0) {
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }

  // Current streak allowing today to still be in progress (skip trailing 0 only for today).
  let streakDays = 0;
  for (let i = counts.length - 1; i >= 0; i--) {
    if (counts[i].sessions > 0) {
      streakDays += 1;
    } else if (i === counts.length - 1) {
      continue;
    } else {
      break;
    }
  }

  // Half-over-half activity momentum scaled to a compact integer delta.
  const mid = Math.floor(counts.length / 2);
  const firstHalf = counts.slice(0, mid).reduce((acc, c) => acc + c.sessions, 0);
  const secondHalf = counts.slice(mid).reduce((acc, c) => acc + c.sessions, 0);
  const sixMonthDelta =
    firstHalf === 0
      ? secondHalf > 0
        ? Math.min(25, Math.round(secondHalf / 5))
        : 0
      : Math.max(-25, Math.min(25, Math.round(((secondHalf - firstHalf) / firstHalf) * 18)));

  return { buckets, activeDays, streakDays, longestStreak, sixMonthDelta };
}

function chooseArchetype(axes: {
  harness: number;
  agentic: number;
  efficiency: number;
  spectrum: number;
  consistency: number;
}, totalSessions: number): ArchetypeId {
  if (totalSessions < 3) return "emerging_builder";
  const scores: Array<[ArchetypeId, number]> = [
    ["harness_architect", axes.harness],
    ["agentic_orchestrator", axes.agentic],
    ["efficiency_engineer", axes.efficiency],
    ["fullstack_builder", axes.spectrum],
    ["multi_tool_polyglot", axes.consistency],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  const [topId, topScore] = scores[0];
  const spread = topScore - scores[scores.length - 1][1];
  if (spread <= 8 && topScore >= 65) return "fullstack_builder";
  return topId;
}

export interface ComputePortfolioOptions {
  window: WindowOption;
  showCost?: boolean;
  gitCrossCheck?: GitCrossCheck;
  now?: Date;
}

export function computePortfolio(
  signals: ToolScanSignal[],
  opts: ComputePortfolioOptions
): PayloadV1 {
  const now = opts.now ?? new Date();
  const totalSessions = signals.reduce((sum, s) => sum + s.sessions, 0);
  const detectedToolCount = signals.filter((s) => s.detected).length;
  const activeToolCount = signals.filter((s) => s.sessions > 0).length;

  // Aggregate harness across tools (dedup categories and instruction types).
  const instructionTypes = new Set<string>();
  const mcpCategories = new Set<McpCategory>();
  let instructionFiles = 0;
  let customSkills = 0;
  let mcpCount = 0;
  let hooks = 0;
  let plugins = 0;

  // Aggregate agentic, token, spectrum, and daily activity.
  let tasks = 0;
  let totalToolCalls = 0;
  let planModeTasks = 0;
  let subagentTasks = 0;
  let editTasks = 0;
  let verifyAfterEditTasks = 0;
  let focusedSessions = 0;
  let focusTotal = 0;

  let tokenDataAvailable = false;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalCacheCreation = 0;
  let totalOutput = 0;

  let tiersFrontier = 0;
  let tiersBalanced = 0;
  let tiersFast = 0;

  const specRaw = {
    feature: 0,
    debug: 0,
    testVerify: 0,
    refactor: 0,
    designReview: 0,
  };

  const dailyCounts: Record<string, number> = {};
  let hasCli = false;
  let hasIde = false;

  for (const s of signals) {
    s.harness.instructionTypes.forEach((t) => instructionTypes.add(t));
    s.harness.mcpCategories.forEach((c) => mcpCategories.add(c));
    instructionFiles += s.harness.instructionFiles;
    customSkills += s.harness.customSkills;
    mcpCount += s.harness.mcpCount;
    hooks += s.harness.hooks;
    plugins += s.harness.plugins;

    tasks += s.agentic.tasks;
    totalToolCalls += s.agentic.totalToolCalls;
    planModeTasks += s.agentic.planModeTasks;
    subagentTasks += s.agentic.subagentTasks;
    editTasks += s.agentic.editTasks;
    verifyAfterEditTasks += s.agentic.verifyAfterEditTasks;
    focusedSessions += s.agentic.focusedSessions;
    focusTotal += s.agentic.totalSessionCountForFocus;

    if (s.tokenUsage.available) {
      tokenDataAvailable = true;
      totalInput += s.tokenUsage.inputTokens;
      totalCacheRead += s.tokenUsage.cacheReadTokens;
      totalCacheCreation += s.tokenUsage.cacheCreationTokens;
      totalOutput += s.tokenUsage.outputTokens;
    }

    tiersFrontier += s.modelTiers.frontier;
    tiersBalanced += s.modelTiers.balanced;
    tiersFast += s.modelTiers.fast;

    specRaw.feature += s.spectrum.feature;
    specRaw.debug += s.spectrum.debug;
    specRaw.testVerify += s.spectrum.testVerify;
    specRaw.refactor += s.spectrum.refactor;
    specRaw.designReview += s.spectrum.designReview;

    for (const [date, count] of Object.entries(s.activeDates)) {
      dailyCounts[date] = (dailyCounts[date] ?? 0) + count;
    }

    if (s.sessions > 0) {
      if (s.kind === "CLI" || s.kind === "IDE/CLI") hasCli = true;
      if (s.kind === "IDE" || s.kind === "IDE/CLI") hasIde = true;
    }
  }

  // Axis 1: Harness & Environment Design (25%)
  const harnessScore = clamp(
    Math.min(28, instructionFiles * 5 + instructionTypes.size * 4) +
      Math.min(24, customSkills * 4) +
      Math.min(28, mcpCategories.size * 7 + Math.min(8, mcpCount)) +
      Math.min(20, hooks * 6 + plugins * 2)
  );

  // Axis 2: Agentic Depth & Orchestration (25%)
  const avgSteps = tasks > 0 ? round2(totalToolCalls / tasks) : 0;
  const planRatio = tasks > 0 ? round2(planModeTasks / tasks) : 0;
  const subagentRatio = tasks > 0 ? round2(subagentTasks / tasks) : 0;
  const verifyRatio = editTasks > 0 ? round2(verifyAfterEditTasks / editTasks) : 0;
  const agenticScore =
    tasks === 0
      ? 0
      : clamp(
          Math.min(34, (avgSteps / 10) * 34) +
            Math.min(22, (planRatio / 0.35) * 22) +
            Math.min(22, (subagentRatio / 0.25) * 22) +
            Math.min(22, (verifyRatio / 0.65) * 22)
        );

  // Axis 3: Context & Cost Efficiency (20%)
  const totalPromptTokens = totalInput + totalCacheRead + totalCacheCreation;
  const cacheHitRatio =
    tokenDataAvailable && totalPromptTokens > 0 ? round2(totalCacheRead / totalPromptTokens) : null;
  const focusedSessionRatio = focusTotal > 0 ? round2(focusedSessions / focusTotal) : null;
  const totalTiers = tiersFrontier + tiersBalanced + tiersFast;
  const fastAndBalancedRatio = totalTiers > 0 ? (tiersFast + tiersBalanced) / totalTiers : 0;
  const tierThreshold = totalTiers > 0 ? Math.max(1, totalTiers * 0.05) : 1;
  const tierMixBonus =
    totalTiers === 0
      ? 0
      : tiersFast >= tierThreshold && tiersFrontier >= tierThreshold
        ? 24
        : fastAndBalancedRatio >= 0.35
          ? 18
          : 12;

  const efficiencyScore =
    totalSessions === 0
      ? 0
      : tokenDataAvailable && cacheHitRatio !== null
        ? clamp(
            Math.min(50, (cacheHitRatio / 0.8) * 50) +
              tierMixBonus +
              Math.min(26, (focusedSessionRatio ?? 0.6) * 26)
          )
        : clamp(
            35 +
              tierMixBonus * 0.8 +
              Math.min(30, (focusedSessionRatio ?? 0.65) * 30)
          );

  // Axis 4: Engineering Work Spectrum (15%)
  const rawTotal =
    specRaw.feature + specRaw.debug + specRaw.testVerify + specRaw.refactor + specRaw.designReview;
  const spectrum =
    rawTotal === 0
      ? { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0 }
      : (() => {
          const pct = (n: number) => Math.round((n / rawTotal) * 100);
          const s = {
            feature: pct(specRaw.feature),
            debug: pct(specRaw.debug),
            testVerify: pct(specRaw.testVerify),
            refactor: pct(specRaw.refactor),
            designReview: pct(specRaw.designReview),
          };
          const diff = 100 - (s.feature + s.debug + s.testVerify + s.refactor + s.designReview);
          s.feature = Math.max(0, s.feature + diff);
          return s;
        })();

  const probs = [
    spectrum.feature,
    spectrum.debug,
    spectrum.testVerify,
    spectrum.refactor,
    spectrum.designReview,
  ]
    .map((p) => p / 100)
    .filter((p) => p > 0);
  const entropy = probs.reduce((acc, p) => acc - p * Math.log(p), 0);
  const normalizedEntropy = Math.log(5) > 0 ? entropy / Math.log(5) : 0;
  const gitTestBonus = opts.gitCrossCheck ? Math.min(10, Math.round(opts.gitCrossCheck.testFileChangeRatio * 30)) : 0;
  const spectrumScore =
    rawTotal === 0
      ? 0
      : clamp(
          Math.min(62, normalizedEntropy * 62) +
            Math.min(28, spectrum.testVerify * 1.1 + spectrum.debug * 0.4 + spectrum.refactor * 0.5) +
            gitTestBonus
        );

  // Axis 5: Consistency & Multi-Tool Mastery (15%)
  const activity = buildHeatmapBuckets(dailyCounts, now);
  const cliIdeBonus = hasCli && hasIde ? 18 : 0;
  const consistencyScore =
    totalSessions === 0
      ? 0
      : clamp(
          Math.min(34, (activity.activeDays / 90) * 34) +
            Math.min(20, (activity.longestStreak / 14) * 20) +
            Math.min(28, activeToolCount * 7) +
            cliIdeBonus
        );

  const overallScore = clamp(
    harnessScore * 0.25 +
      agenticScore * 0.25 +
      efficiencyScore * 0.2 +
      spectrumScore * 0.15 +
      consistencyScore * 0.15
  );

  const archetype = chooseArchetype(
    {
      harness: harnessScore,
      agentic: agenticScore,
      efficiency: efficiencyScore,
      spectrum: spectrumScore,
      consistency: consistencyScore,
    },
    totalSessions
  );

  const tools = [...signals]
    .sort((a, b) => {
      if (a.detected !== b.detected) return a.detected ? -1 : 1;
      return b.sessions - a.sessions;
    })
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      detected: s.detected,
      sessions: s.sessions,
      share: totalSessions > 0 ? Math.round((s.sessions / totalSessions) * 100) : 0,
      activeDays: Object.keys(s.activeDates).length,
      modes: s.modes,
      modelTiers: s.modelTiers,
      ...(s.note ? { note: s.note } : {}),
    }));

  const balancedCount = [
    spectrum.feature,
    spectrum.debug,
    spectrum.testVerify,
    spectrum.refactor,
    spectrum.designReview,
  ].filter((v) => v >= 5).length;

  const basePayload = {
    schemaVersion: SCHEMA_VERSION,
    cliVersion: CLI_VERSION,
    window: opts.window,
    generatedAt: now.toISOString(),
    integrityHash: "sha256:pending",
    privacy: {
      promptsIncluded: false as const,
      sourceCodeIncluded: false as const,
      repoNamesIncluded: false as const,
      costAndTokensHidden: !opts.showCost,
      mcpNamesAnonymized: true as const,
    },
    archetype,
    overallScore,
    totalSessions,
    detectedToolCount,
    totalAdapters: 8 as const,
    axes: {
      harness: {
        score: harnessScore,
        available: detectedToolCount > 0 || instructionFiles > 0 || customSkills > 0,
        evidence: {
          instructionFiles,
          customSkills,
          mcpCategories: [...mcpCategories].sort(),
          mcpCount,
          hooks,
          plugins,
        },
      },
      agentic: {
        score: agenticScore,
        available: tasks > 0,
        evidence: {
          avgStepsPerTask: avgSteps,
          planModePct: Math.round(planRatio * 100),
          subagentPct: Math.round(subagentRatio * 100),
          verifyLoopPct: Math.round(verifyRatio * 100),
        },
      },
      efficiency: {
        score: efficiencyScore,
        available: totalSessions > 0,
        evidence: {
          cacheHitPct: cacheHitRatio !== null ? Math.round(cacheHitRatio * 100) : "N/A",
          focusedSessionPct: focusedSessionRatio !== null ? Math.round(focusedSessionRatio * 100) : "N/A",
          fastTierPct: totalTiers > 0 ? Math.round((tiersFast / totalTiers) * 100) : 0,
          frontierTierPct: totalTiers > 0 ? Math.round((tiersFrontier / totalTiers) * 100) : 0,
          tokenDataAvailable,
        },
      },
      spectrum: {
        score: spectrumScore,
        available: rawTotal > 0,
        evidence: {
          activeAreas: `${balancedCount}/5`,
          testVerifyPct: spectrum.testVerify,
          debugRefactorPct: spectrum.debug + spectrum.refactor,
        },
      },
      consistency: {
        score: consistencyScore,
        available: totalSessions > 0,
        evidence: {
          activeTools: `${activeToolCount}/8`,
          cliAndIdeHybrid: hasCli && hasIde,
          activeDays: activity.activeDays,
          longestStreak: activity.longestStreak,
          sixMonthDelta: activity.sixMonthDelta,
        },
      },
    },
    tools,
    spectrum,
    efficiency: {
      cacheHitRatio,
      verifyLoopRatio: editTasks > 0 ? verifyRatio : null,
      avgStepsPerTask: tasks > 0 ? avgSteps : null,
      focusedSessionRatio,
      tokenDataAvailable,
      ...(opts.showCost && tokenDataAvailable
        ? { totalTokensBucket: formatTokenBucket(totalPromptTokens + totalOutput) }
        : {}),
    },
    harness: {
      instructionFiles,
      instructionTypes: [...instructionTypes].sort(),
      customSkills,
      mcpCategories: [...mcpCategories].sort(),
      mcpCount,
      hooks,
      plugins,
    },
    activity,
    ...(opts.gitCrossCheck ? { gitCrossCheck: opts.gitCrossCheck } : {}),
  };

  const integrityHash = computeIntegrityHash(basePayload as unknown as Record<string, unknown>);
  const validated = PayloadV1Schema.parse({
    ...basePayload,
    integrityHash,
  });

  const audit = assertPrivacyClean(validated);
  if (!audit.ok) {
    throw new Error(`Privacy audit blocked output: ${audit.violations.join("; ")}`);
  }

  return validated;
}
