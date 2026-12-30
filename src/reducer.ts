import { assertPrivacyClean, bucketTokenVolume, canonicalStringify, computeContentDigest } from "./privacy.js";
import {
  CLI_VERSION,
  METHODOLOGY_VERSION,
  MIN_AXIS_SAMPLES,
  MIN_DIRECT_DAYS_FOR_SCORE,
  MIN_DIRECT_SESSIONS_FOR_SCORE,
  MIN_SPECTRUM_CLASSIFIED_COVERAGE,
  MIN_VERIFY_OUTCOME_COVERAGE,
  PayloadV2Schema,
  SCHEMA_VERSION,
  SubmissionV2Schema,
  TOOL_CATALOG,
  type ActivityBucket,
  type ArchetypeId,
  type InstructionType,
  type McpCategory,
  type PayloadV2,
  type SubmissionV2,
  type TokenVolumeBucket,
  type ToolId,
  type ToolSubmission,
} from "./schema.js";

function clamp(n: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function largestRemainderPercents(counts: readonly number[]): number[] {
  const total = counts.reduce((acc, c) => acc + Math.max(0, c), 0);
  if (total <= 0) return counts.map(() => 0);

  const exact = counts.map((c, idx) => {
    const raw = (Math.max(0, c) / total) * 100;
    const floored = Math.floor(raw);
    return { idx, floored, rem: raw - floored };
  });

  const remaining = 100 - exact.reduce((acc, e) => acc + e.floored, 0);
  const byRem = [...exact].sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : a.idx - b.idx));
  for (let i = 0; i < remaining && i < byRem.length; i++) {
    byRem[i].floored += 1;
  }

  return exact.map((e) => e.floored);
}

const BUCKET_ORDER: TokenVolumeBucket[] = ["<100K", "100K-1M", "1M-10M", "10M-100M", "100M-1B", "1B+"];

function combineBuckets(buckets: TokenVolumeBucket[]): TokenVolumeBucket | null {
  if (buckets.length === 0) return null;
  let maxIdx = 0;
  for (const b of buckets) {
    const idx = BUCKET_ORDER.indexOf(b);
    if (idx > maxIdx) maxIdx = idx;
  }
  return BUCKET_ORDER[maxIdx];
}

function buildActivityFromDaily(
  dailyCounts: Map<string, number>,
  windowStart: string,
  windowEnd: string
): PayloadV2["activity"] {
  const endMs = Date.parse(`${windowEnd}T00:00:00Z`);
  const gridDays = 182;
  const startGridMs = endMs - (gridDays - 1) * 86_400_000;

  const rawRows: Array<{ date: string; observed: boolean; sessions: number }> = [];
  for (let i = 0; i < gridDays; i++) {
    const date = new Date(startGridMs + i * 86_400_000).toISOString().slice(0, 10);
    const observed = date >= windowStart && date <= windowEnd;
    rawRows.push({
      date,
      observed,
      sessions: observed ? dailyCounts.get(date) ?? 0 : 0,
    });
  }

  const nonZero = rawRows
    .filter((r) => r.observed && r.sessions > 0)
    .map((r) => r.sessions)
    .sort((a, b) => a - b);
  const p25 = nonZero[Math.floor(nonZero.length * 0.25)] ?? 1;
  const p50 = nonZero[Math.floor(nonZero.length * 0.5)] ?? 2;
  const p80 = nonZero[Math.floor(nonZero.length * 0.8)] ?? 4;

  const buckets: ActivityBucket[] = rawRows.map(({ date, observed, sessions }) => {
    let level = 0;
    if (observed && sessions > 0) {
      if (sessions <= p25) level = 1;
      else if (sessions <= p50) level = 2;
      else if (sessions <= p80) level = 3;
      else level = 4;
    }
    return { date, observed, level, sessions };
  });

  const windowSpanDays = Math.min(
    366,
    Math.max(1, Math.floor((endMs - Date.parse(`${windowStart}T00:00:00Z`)) / 86_400_000) + 1)
  );
  let activeDays = 0;
  let longestStreak = 0;
  let running = 0;
  const orderedDates: Array<{ date: string; sessions: number }> = [];
  const winStartMs = endMs - (windowSpanDays - 1) * 86_400_000;
  for (let i = 0; i < windowSpanDays; i++) {
    const date = new Date(winStartMs + i * 86_400_000).toISOString().slice(0, 10);
    const sessions = dailyCounts.get(date) ?? 0;
    orderedDates.push({ date, sessions });
    if (sessions > 0) {
      activeDays += 1;
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }

  let streakDays = 0;
  for (let i = orderedDates.length - 1; i >= 0; i--) {
    if (orderedDates[i].sessions > 0) streakDays += 1;
    else if (i === orderedDates.length - 1) continue;
    else break;
  }

  let trendComparable = false;
  let trendDeltaPct: number | null = null;
  if (windowSpanDays >= 28) {
    const mid = Math.floor(orderedDates.length / 2);
    const firstHalf = orderedDates.slice(0, mid).reduce((acc, r) => acc + r.sessions, 0);
    const secondHalf = orderedDates.slice(orderedDates.length - mid).reduce((acc, r) => acc + r.sessions, 0);
    if (firstHalf >= 5) {
      trendComparable = true;
      trendDeltaPct = Math.max(-100, Math.min(100, Math.round(((secondHalf - firstHalf) / firstHalf) * 100)));
    }
  }

  return {
    unit: "sessions_by_first_in_window_day",
    gridDays,
    activeDays,
    streakDays,
    longestStreak,
    trendComparable,
    trendDeltaPct,
    buckets,
  };
}

function chooseArchetype(
  eligible: boolean,
  axes: {
    harness: number;
    agentic: number;
    efficiency: number;
    spectrum: number;
    consistency: number;
  }
): ArchetypeId {
  if (!eligible) return "insufficient_evidence";
  const scores: Array<[ArchetypeId, number]> = [
    ["harness_architect", axes.harness],
    ["agentic_orchestrator", axes.agentic],
    ["efficiency_engineer", axes.efficiency],
    ["fullstack_builder", axes.spectrum],
    ["multi_tool_polyglot", axes.consistency],
  ];
  scores.sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])));
  const [topId, topScore] = scores[0];
  const spread = topScore - scores[scores.length - 1][1];
  if (spread <= 8 && topScore >= 65) return "fullstack_builder";
  return topId;
}

export interface ReduceOptions {
  excludeTools?: readonly ToolId[];
}

export function serializeCanonicalPayload(payload: PayloadV2): string {
  return canonicalStringify(payload);
}

/**
 * Pure deterministic reducer from validated SubmissionV2 to closed PayloadV2.
 * - Excluded tools are removed BEFORE computing any metric, coverage counter, share, or digest.
 * - All-tools-excluded emits a genuine empty projection (tools: []).
 * - Metadata-only tools NEVER alter behavioral scores, direct shares, or harness score.
 * - Scoring is strictly monotone and coverage-gated (no step-volume, tool-breadth, or unknown-outcome bonuses).
 */
export function reduceSubmissionV2(rawSubmission: unknown, opts: ReduceOptions = {}): PayloadV2 {
  const submission: SubmissionV2 = SubmissionV2Schema.parse(rawSubmission);
  const excludeSet = new Set<ToolId>(opts.excludeTools ?? []);
  const visibleTools: ToolSubmission[] = submission.tools.filter((t) => !excludeSet.has(t.id));

  const sortedTools = [...visibleTools].sort((a, b) => {
    if (a.detected !== b.detected) return a.detected ? -1 : 1;
    if (a.telemetryLevel === "direct" && b.telemetryLevel !== "direct") return -1;
    if (a.telemetryLevel !== "direct" && b.telemetryLevel === "direct") return 1;
    if (b.sessions !== a.sessions) return b.sessions - a.sessions;
    return a.id.localeCompare(b.id);
  });

  const directToolsList = sortedTools.filter((t) => t.telemetryLevel === "direct");
  const directActiveTools = directToolsList.filter((t) => t.sessions > 0);
  const metadataOnlyToolsList = sortedTools.filter((t) => t.telemetryLevel === "metadata_only");
  const directSessions = directToolsList.reduce((sum, t) => sum + t.sessions, 0);
  const metadataSessions = metadataOnlyToolsList.reduce((sum, t) => sum + t.sessions, 0);
  const totalSessions = directSessions;
  const detectedToolCount = sortedTools.filter((t) => t.detected).length;

  const directShares = largestRemainderPercents(directToolsList.map((t) => t.sessions));
  const shareByToolId = new Map<ToolId, number>();
  directToolsList.forEach((t, idx) => shareByToolId.set(t.id, directShares[idx]));

  const scanCoverage = {
    truncated: sortedTools.some((t) => t.coverage.truncated),
    skippedUnreadable: sortedTools.reduce((a, t) => a + t.coverage.skippedUnreadable, 0),
    skippedSymlinks: sortedTools.reduce((a, t) => a + t.coverage.skippedSymlinks, 0),
    skippedOversizedLines: sortedTools.reduce((a, t) => a + t.coverage.skippedOversizedLines, 0),
    skippedArchives: sortedTools.reduce((a, t) => a + t.coverage.skippedArchives, 0),
    undatedRecords: sortedTools.reduce((a, t) => a + t.coverage.undatedRecords, 0),
    projectDirsScanned: submission.workspaceScope.projectDirsScanned,
    projectDirsCapped: submission.workspaceScope.projectDirsCapped,
  };

  const directInstTypes = new Set<InstructionType>();
  const directMcpCats = new Set<McpCategory>();
  let directInstFiles = 0;
  let directSkills = 0;
  let directMcpRegs = 0;
  let directHooks = 0;
  let directPlugins = 0;

  const invInstTypes = new Set<InstructionType>();
  const invMcpCats = new Set<McpCategory>();
  let invInstFiles = 0;
  let invSkills = 0;
  let invMcpRegs = 0;
  let invHooks = 0;
  let invPlugins = 0;

  let tasks = 0;
  let totalToolCalls = 0;
  let planModeTasks = 0;
  let subagentParentTasks = 0;
  let childSubagentRuns = 0;
  let editTasks = 0;
  let verifyAttempted = 0;
  let verifyPassed = 0;
  let verifyUnknown = 0;

  let weightedCacheSum = 0;
  let tokenTurnsTotal = 0;
  const tokenBuckets: TokenVolumeBucket[] = [];

  const hasKnownTiers = (t: ToolSubmission) =>
    t.modelTiers.frontier + t.modelTiers.balanced + t.modelTiers.fast > 0;
  const turnUnitTools = directToolsList.filter((t) => t.modelTiers.unit === "turn" && hasKnownTiers(t));
  const tierSourceTools =
    turnUnitTools.length > 0
      ? turnUnitTools
      : directToolsList.filter((t) => t.modelTiers.unit === "session" && hasKnownTiers(t));
  let frontier = 0;
  let balanced = 0;
  let fast = 0;
  let unknownTier = 0;

  const specRaw = {
    feature: 0,
    debug: 0,
    testVerify: 0,
    refactor: 0,
    designReview: 0,
    unclassified: 0,
  };

  const directDailyCounts = new Map<string, number>();

  for (const t of sortedTools) {
    if (t.telemetryLevel === "direct") {
      t.harness.instructionTypes.forEach((it) => directInstTypes.add(it));
      t.harness.mcpCategories.forEach((mc) => directMcpCats.add(mc));
      directInstFiles += t.harness.instructionFiles;
      directSkills += t.harness.customSkills;
      directMcpRegs += t.harness.mcpRegistrations;
      directHooks += t.harness.hooks;
      directPlugins += t.harness.plugins;
    } else if (t.detected) {
      t.harness.instructionTypes.forEach((it) => invInstTypes.add(it));
      t.harness.mcpCategories.forEach((mc) => invMcpCats.add(mc));
      invInstFiles += t.harness.instructionFiles;
      invSkills += t.harness.customSkills;
      invMcpRegs += t.harness.mcpRegistrations;
      invHooks += t.harness.hooks;
      invPlugins += t.harness.plugins;
    }

    if (t.telemetryLevel !== "direct") continue;

    for (const d of t.dailySessions) {
      directDailyCounts.set(d.date, (directDailyCounts.get(d.date) ?? 0) + d.sessions);
    }

    if (!t.observed.available) continue;

    tasks += t.observed.tasks;
    totalToolCalls += t.observed.toolCalls;
    planModeTasks += t.observed.planModeTasks;
    subagentParentTasks += t.observed.subagentParentTasks;
    childSubagentRuns += t.observed.childSubagentRuns;
    editTasks += t.observed.editTasks;
    verifyAttempted += t.observed.verifyAttemptedAfterLastEditTasks;
    verifyPassed += t.observed.verifyPassedAfterLastEditTasks;
    verifyUnknown += t.observed.verifyUnknownOutcomeTasks;

    if (t.observed.tokenTurns > 0 && t.observed.cacheReadRatio !== null) {
      tokenTurnsTotal += t.observed.tokenTurns;
      weightedCacheSum += t.observed.cacheReadRatio * t.observed.tokenTurns;
    }
    if (t.observed.tokenVolumeBucket !== null) {
      tokenBuckets.push(t.observed.tokenVolumeBucket);
    }

    specRaw.feature += t.observed.spectrumCounts.feature;
    specRaw.debug += t.observed.spectrumCounts.debug;
    specRaw.testVerify += t.observed.spectrumCounts.testVerify;
    specRaw.refactor += t.observed.spectrumCounts.refactor;
    specRaw.designReview += t.observed.spectrumCounts.designReview;
    specRaw.unclassified += t.observed.spectrumCounts.unclassified;
  }

  for (const t of tierSourceTools) {
    frontier += t.modelTiers.frontier;
    balanced += t.modelTiers.balanced;
    fast += t.modelTiers.fast;
    unknownTier += t.modelTiers.unknown;
  }
  if (tierSourceTools.length === 0) {
    for (const t of directToolsList) {
      unknownTier += t.modelTiers.unknown;
    }
  }

  // For window="all", always derive windowStart strictly from visible direct dates
  // so absent/metadata/hidden tools cannot shift the public start date, score, or digest.
  const visibleDailyDates = [...directDailyCounts.keys()].sort();
  const effectiveWindowStart =
    submission.window === "all"
      ? (visibleDailyDates[0] ?? submission.windowEnd)
      : submission.windowStart;

  const activity = buildActivityFromDaily(directDailyCounts, effectiveWindowStart, submission.windowEnd);
  const endMs = Date.parse(`${submission.windowEnd}T00:00:00Z`);
  const windowSpanDays = Math.min(
    366,
    Math.max(1, Math.floor((endMs - Date.parse(`${effectiveWindowStart}T00:00:00Z`)) / 86_400_000) + 1)
  );

  // Axis 1: Harness (direct tools ONLY — adding metadata_only tools cannot alter harness score!)
  const harnessAvailable =
    directSessions > 0 &&
    (directInstFiles > 0 || directSkills > 0 || directMcpRegs > 0 || directHooks > 0 || directPlugins > 0);
  const harnessScore = harnessAvailable
    ? clamp(
        Math.min(28, directInstFiles * 5 + directInstTypes.size * 4) +
          Math.min(24, directSkills * 4) +
          Math.min(28, directMcpCats.size * 7 + Math.min(8, directMcpRegs)) +
          Math.min(20, directHooks * 6 + directPlugins * 2)
      )
    : null;

  // Axis 2: Agentic Discipline — coverage-gated & strictly monotone (NO avgSteps bonus, NO 0.7 unknown credit!)
  const avgSteps = tasks > 0 ? Math.round((totalToolCalls / tasks) * 100) / 100 : null;
  const planRatio = tasks > 0 ? round3(planModeTasks / tasks) : null;
  const subagentParentRatio = tasks > 0 ? round3(subagentParentTasks / tasks) : null;
  const verifyAttemptedRatio = editTasks > 0 ? round3(verifyAttempted / editTasks) : null;
  const verifyOutcomeKnown = verifyAttempted - verifyUnknown;
  const verifyOutcomeCoverage = verifyAttempted > 0 ? verifyOutcomeKnown / verifyAttempted : 1;
  const verifyOutcomeCoveragePct =
    verifyAttempted > 0 ? clamp(verifyOutcomeCoverage * 100) : null;
  const verifyPassedRatio =
    editTasks > 0 && verifyOutcomeCoverage >= MIN_VERIFY_OUTCOME_COVERAGE ? round3(verifyPassed / editTasks) : null;

  const agenticSampleOk =
    tasks >= MIN_AXIS_SAMPLES &&
    tasks >= Math.ceil(directSessions * 0.8) &&
    (verifyAttempted === 0 || verifyOutcomeCoverage >= MIN_VERIFY_OUTCOME_COVERAGE);
  const agenticScore = agenticSampleOk
    ? clamp(
        Math.min(30, ((planRatio ?? 0) / 0.35) * 30) +
          Math.min(25, ((subagentParentRatio ?? 0) / 0.25) * 25) +
          Math.min(45, ((editTasks > 0 ? verifyPassed / editTasks : 0) / 0.65) * 45)
      )
    : null;

  // Axis 3: Context Efficiency — requires >=30 turns AND >=80% turn-to-session coverage
  const tokenDataAvailable = tokenTurnsTotal > 0;
  const cacheHitRatio = tokenDataAvailable ? round3(weightedCacheSum / tokenTurnsTotal) : null;
  const efficiencySampleOk =
    tokenDataAvailable &&
    cacheHitRatio !== null &&
    tokenTurnsTotal >= MIN_AXIS_SAMPLES &&
    tokenTurnsTotal >= Math.ceil(directSessions * 0.8);
  const efficiencyScore = efficiencySampleOk ? clamp((cacheHitRatio / 0.85) * 100) : null;

  const knownTiers = frontier + balanced + fast;
  const tierPcts = knownTiers > 0 ? largestRemainderPercents([frontier, balanced, fast]) : null;

  // Axis 4: Engineering Work Spectrum — requires >=30 classified events AND >=80% per-session volume
  const classifiedCounts = [
    specRaw.feature,
    specRaw.debug,
    specRaw.testVerify,
    specRaw.refactor,
    specRaw.designReview,
  ];
  const classifiedTotal = classifiedCounts.reduce((acc, n) => acc + n, 0);
  const spectrumPcts = largestRemainderPercents(classifiedCounts);
  const spectrum = {
    feature: spectrumPcts[0],
    debug: spectrumPcts[1],
    testVerify: spectrumPcts[2],
    refactor: spectrumPcts[3],
    designReview: spectrumPcts[4],
  };
  const spectrumAvailable =
    classifiedTotal >= MIN_AXIS_SAMPLES &&
    classifiedTotal >= Math.ceil(directSessions * 0.8) &&
    totalToolCalls > 0 &&
    classifiedTotal / totalToolCalls >= MIN_SPECTRUM_CLASSIFIED_COVERAGE;
  const unroundedProbs = classifiedCounts.map((c) => (classifiedTotal > 0 ? c / classifiedTotal : 0)).filter((p) => p > 0);
  const entropy = unroundedProbs.reduce((acc, p) => acc - p * Math.log(p), 0);
  const normalizedEntropy = Math.log(5) > 0 ? entropy / Math.log(5) : 0;
  const rawTestPct = classifiedTotal > 0 ? (specRaw.testVerify / classifiedTotal) * 100 : 0;
  const rawDebugPct = classifiedTotal > 0 ? (specRaw.debug / classifiedTotal) * 100 : 0;
  const rawRefactorPct = classifiedTotal > 0 ? (specRaw.refactor / classifiedTotal) * 100 : 0;
  const spectrumScore = spectrumAvailable
    ? clamp(
        Math.min(68, normalizedEntropy * 68) +
          Math.min(32, rawTestPct * 1.2 + rawDebugPct * 0.45 + rawRefactorPct * 0.55)
      )
    : null;

  // Axis 5: Consistency & Active Rhythm — NO multi-tool breadth bonus!
  const consistencyAvailable =
    directSessions >= MIN_DIRECT_SESSIONS_FOR_SCORE && activity.activeDays >= MIN_DIRECT_DAYS_FOR_SCORE;
  const consistencyDayDenominator = Math.min(90, windowSpanDays);
  const consistencyScore = consistencyAvailable
    ? clamp(
        Math.min(65, (activity.activeDays / Math.max(1, consistencyDayDenominator)) * 65) +
          Math.min(35, (activity.longestStreak / 14) * 35)
      )
    : null;

  const availableAxesCount = [
    harnessScore !== null,
    agenticScore !== null,
    efficiencyScore !== null,
    spectrumScore !== null,
    consistencyScore !== null,
  ].filter(Boolean).length;

  const directSkippedUnreadable = directToolsList.reduce((a, t) => a + t.coverage.skippedUnreadable, 0);
  const discoveryIncomplete = directSessions > 0 && directSkippedUnreadable >= directSessions;

  let insufficientReason: PayloadV2["eligibility"]["insufficientReason"] = "none";
  if (directSessions < MIN_DIRECT_SESSIONS_FOR_SCORE) {
    insufficientReason = "insufficient_direct_sessions";
  } else if (activity.activeDays < MIN_DIRECT_DAYS_FOR_SCORE) {
    insufficientReason = "insufficient_active_days";
  } else if (discoveryIncomplete) {
    insufficientReason = "incomplete_direct_coverage";
  } else if (availableAxesCount < 5) {
    insufficientReason = "missing_required_axis";
  }

  const compositeEligible = insufficientReason === "none";
  const overallScore =
    compositeEligible &&
    harnessScore !== null &&
    agenticScore !== null &&
    efficiencyScore !== null &&
    spectrumScore !== null &&
    consistencyScore !== null
      ? clamp(
          harnessScore * 0.25 +
            agenticScore * 0.25 +
            efficiencyScore * 0.2 +
            spectrumScore * 0.15 +
            consistencyScore * 0.15
        )
      : null;

  const archetype = chooseArchetype(compositeEligible, {
    harness: harnessScore ?? 0,
    agentic: agenticScore ?? 0,
    efficiency: efficiencyScore ?? 0,
    spectrum: spectrumScore ?? 0,
    consistency: consistencyScore ?? 0,
  });

  const activeAreas = spectrumPcts.filter((p) => p >= 5).length;

  const basePayload: Omit<PayloadV2, "contentDigest"> = {
    schemaVersion: SCHEMA_VERSION,
    methodologyVersion: METHODOLOGY_VERSION,
    cliVersion: submission.cliVersion,
    provenance: submission.provenance,
    window: submission.window,
    windowStart: effectiveWindowStart,
    windowEnd: submission.windowEnd,
    generatedAt: submission.generatedAt,
    privacy: {
      promptsIncluded: false,
      sourceCodeIncluded: false,
      repoNamesIncluded: false,
      costAndTokensHidden: submission.privacy.costAndTokensHidden,
      mcpNamesAnonymized: true,
    },
    scanCoverage,
    eligibility: {
      compositeEligible,
      minDirectSessions: MIN_DIRECT_SESSIONS_FOR_SCORE,
      minDirectActiveDays: MIN_DIRECT_DAYS_FOR_SCORE,
      directSessions,
      directActiveDays: activity.activeDays,
      availableAxesCount,
      excludedMetadataTools: metadataOnlyToolsList.map((t) => t.id),
      insufficientReason,
    },
    archetype,
    overallScore,
    totalSessions,
    directSessions,
    metadataSessions,
    detectedToolCount,
    totalAdapters: 8,
    axes: {
      harness: {
        score: harnessScore,
        available: harnessAvailable,
        evidence: {
          instructionFiles: directInstFiles,
          customSkills: directSkills,
          mcpCategories: [...directMcpCats].sort() as McpCategory[],
          mcpRegistrations: directMcpRegs,
          hooks: directHooks,
          plugins: directPlugins,
        },
      },
      agentic: {
        score: agenticScore,
        available: agenticSampleOk,
        evidence: {
          observedTasks: tasks,
          avgStepsPerTask: avgSteps,
          planModePct: planRatio !== null ? clamp(planRatio * 100) : null,
          subagentParentPct: subagentParentRatio !== null ? clamp(subagentParentRatio * 100) : null,
          childSubagentRuns,
          verifyAttemptedPct: verifyAttemptedRatio !== null ? clamp(verifyAttemptedRatio * 100) : null,
          verifyPassedPct: verifyPassedRatio !== null ? clamp(verifyPassedRatio * 100) : null,
          verifyOutcomeCoveragePct,
        },
      },
      efficiency: {
        score: efficiencyScore,
        available: efficiencySampleOk,
        evidence: {
          cacheHitPct: cacheHitRatio !== null ? clamp(cacheHitRatio * 100) : null,
          cacheHitMethod: "turn_weighted_tool_mean",
          tokenTurns: tokenTurnsTotal,
          tokenDataAvailable,
          frontierSharePct: tierPcts ? tierPcts[0] : null,
          balancedSharePct: tierPcts ? tierPcts[1] : null,
          fastSharePct: tierPcts ? tierPcts[2] : null,
          unknownTierCount: unknownTier,
        },
      },
      spectrum: {
        score: spectrumScore,
        available: spectrumAvailable,
        evidence: {
          classifiedEvents: classifiedTotal,
          unclassifiedEvents: specRaw.unclassified,
          activeAreas,
          testVerifyPct: classifiedTotal > 0 ? spectrum.testVerify : null,
          debugRefactorPct: classifiedTotal > 0 ? spectrum.debug + spectrum.refactor : null,
        },
      },
      consistency: {
        score: consistencyScore,
        available: consistencyAvailable,
        evidence: {
          directTools: directActiveTools.length,
          metadataOnlyTools: metadataOnlyToolsList.length,
          directActiveDays: activity.activeDays,
          longestStreak: activity.longestStreak,
          trendComparable: activity.trendComparable,
          trendDeltaPct: activity.trendDeltaPct,
        },
      },
    },
    tools: sortedTools.map((t) => ({
      id: t.id,
      name: TOOL_CATALOG[t.id].name,
      kind: TOOL_CATALOG[t.id].kind,
      telemetryLevel: t.telemetryLevel,
      detected: t.detected,
      reasonCode: t.reasonCode,
      sessions: t.sessions,
      share: shareByToolId.get(t.id) ?? 0,
      activeDays: t.dailySessions.length,
      modes: [...t.modes].sort(),
      modelTiers: t.modelTiers,
      ...(t.coverage.skippedArchives > 0 ? { skippedArchives: t.coverage.skippedArchives } : {}),
    })),
    spectrum,
    efficiency: {
      cacheHitRatio,
      cacheHitMethod: "turn_weighted_tool_mean",
      verifyAttemptedRatio,
      verifyPassedRatio,
      avgStepsPerTask: avgSteps,
      tokenDataAvailable,
      totalTokensBucket: submission.privacy.costAndTokensHidden ? null : combineBuckets(tokenBuckets),
      totalTokensBucketKind: "largest_tool_bucket",
    },
    harness: {
      instructionFiles: directInstFiles,
      instructionTypes: [...directInstTypes].sort() as InstructionType[],
      customSkills: directSkills,
      mcpCategories: [...directMcpCats].sort() as McpCategory[],
      mcpRegistrations: directMcpRegs,
      hooks: directHooks,
      plugins: directPlugins,
    },
    inventoryHarness: {
      instructionFiles: invInstFiles,
      instructionTypes: [...invInstTypes].sort() as InstructionType[],
      customSkills: invSkills,
      mcpCategories: [...invMcpCats].sort() as McpCategory[],
      mcpRegistrations: invMcpRegs,
      hooks: invHooks,
      plugins: invPlugins,
    },
    activity,
    ...(submission.gitCrossCheck ? { gitCrossCheck: submission.gitCrossCheck } : {}),
  };

  const contentDigest = computeContentDigest(basePayload as unknown as Record<string, unknown>);
  const validated = PayloadV2Schema.parse({ ...basePayload, contentDigest });

  const audit = assertPrivacyClean(validated);
  if (!audit.ok) {
    throw new Error(`Privacy audit blocked output (${audit.violations.join(",")})`);
  }

  return validated;
}

const ZERO_COVERAGE = {
  truncated: false,
  skippedUnreadable: 0,
  skippedSymlinks: 0,
  skippedOversizedLines: 0,
  skippedArchives: 0,
  undatedRecords: 0,
};

export function buildSyntheticDemoSubmission(): SubmissionV2 {
  const windowEnd = "2026-12-30";
  const endMs = Date.parse(`${windowEnd}T00:00:00Z`);
  const windowStart = new Date(endMs - 179 * 86_400_000).toISOString().slice(0, 10);

  const claudeDaily: Array<{ date: string; sessions: number }> = [];
  const codexDaily: Array<{ date: string; sessions: number }> = [];
  const agyDaily: Array<{ date: string; sessions: number }> = [];

  for (let i = 0; i < 180; i++) {
    const dt = new Date(endMs - (179 - i) * 86_400_000);
    const date = dt.toISOString().slice(0, 10);
    const dow = dt.getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    if (!isWeekend || i % 5 === 0) {
      claudeDaily.push({ date, sessions: i > 150 ? 2 : 1 });
    }
    if (!isWeekend && i % 2 === 0) {
      codexDaily.push({ date, sessions: 1 });
    }
    if (i % 9 === 0) {
      agyDaily.push({ date, sessions: 1 });
    }
  }

  const sumSessions = (arr: Array<{ sessions: number }>) => arr.reduce((a, b) => a + b.sessions, 0);
  const claudeSessions = sumSessions(claudeDaily);
  const codexSessions = sumSessions(codexDaily);
  const agySessions = sumSessions(agyDaily);

  return {
    schemaVersion: 2,
    methodologyVersion: METHODOLOGY_VERSION,
    cliVersion: CLI_VERSION,
    provenance: "synthetic_demo",
    window: "180d",
    windowStart,
    windowEnd,
    generatedAt: "2026-12-30T02:00:00.000Z",
    privacy: {
      promptsIncluded: false,
      sourceCodeIncluded: false,
      repoNamesIncluded: false,
      costAndTokensHidden: true,
      mcpNamesAnonymized: true,
    },
    workspaceScope: {
      projectDirsScanned: 4,
      projectDirsCapped: false,
    },
    tools: [
      {
        id: "claude-code",
        telemetryLevel: "direct",
        detected: true,
        reasonCode: "ok",
        sessions: claudeSessions,
        dailySessions: claudeDaily,
        modes: ["agentic", "mcp", "plan", "subagent"],
        modelTiers: { frontier: 320, balanced: 780, fast: 210, unknown: 0, unit: "turn" },
        observed: {
          available: true,
          tasks: claudeSessions,
          toolCalls: claudeSessions * 9,
          planModeTasks: Math.round(claudeSessions * 0.34),
          subagentParentTasks: Math.round(claudeSessions * 0.22),
          childSubagentRuns: Math.round(claudeSessions * 0.45),
          editTasks: Math.round(claudeSessions * 0.78),
          verifyAttemptedAfterLastEditTasks: Math.round(claudeSessions * 0.62),
          verifyPassedAfterLastEditTasks: Math.round(claudeSessions * 0.54),
          verifyUnknownOutcomeTasks: 0,
          tokenTurns: 1310,
          cacheReadRatio: 0.78,
          tokenVolumeBucket: null,
          spectrumCounts: { feature: 420, debug: 290, testVerify: 310, refactor: 160, designReview: 180, unclassified: 95 },
        },
        harness: {
          instructionFiles: 4,
          instructionTypes: ["CLAUDE.md"],
          customSkills: 5,
          mcpCategories: ["browser", "database", "docs", "git"],
          mcpRegistrations: 4,
          hooks: 3,
          plugins: 2,
        },
        coverage: { ...ZERO_COVERAGE },
      },
      {
        id: "codex",
        telemetryLevel: "direct",
        detected: true,
        reasonCode: "ok",
        sessions: codexSessions,
        dailySessions: codexDaily,
        modes: ["patch", "plan"],
        modelTiers: { frontier: 85, balanced: 140, fast: 25, unknown: 0, unit: "turn" },
        observed: {
          available: true,
          tasks: codexSessions,
          toolCalls: Math.max(codexSessions * 7, 515),
          planModeTasks: Math.round(codexSessions * 0.28),
          subagentParentTasks: Math.round(codexSessions * 0.1),
          childSubagentRuns: 0,
          editTasks: Math.round(codexSessions * 0.72),
          verifyAttemptedAfterLastEditTasks: Math.round(codexSessions * 0.5),
          verifyPassedAfterLastEditTasks: Math.round(codexSessions * 0.44),
          verifyUnknownOutcomeTasks: 0,
          tokenTurns: 250,
          cacheReadRatio: 0.71,
          tokenVolumeBucket: null,
          spectrumCounts: { feature: 150, debug: 110, testVerify: 120, refactor: 60, designReview: 45, unclassified: 30 },
        },
        harness: {
          instructionFiles: 2,
          instructionTypes: ["AGENTS.md"],
          customSkills: 0,
          mcpCategories: ["git"],
          mcpRegistrations: 1,
          hooks: 0,
          plugins: 0,
        },
        coverage: { ...ZERO_COVERAGE },
      },
      {
        id: "antigravity",
        telemetryLevel: "direct",
        detected: true,
        reasonCode: "ok",
        sessions: agySessions,
        dailySessions: agyDaily,
        modes: ["subagent", "tool_use", "workflows"],
        modelTiers: { frontier: 12, balanced: 44, fast: 18, unknown: 0, unit: "turn" },
        observed: {
          available: true,
          tasks: agySessions,
          toolCalls: agySessions * 11,
          planModeTasks: 0,
          subagentParentTasks: Math.round(agySessions * 0.3),
          childSubagentRuns: Math.round(agySessions * 0.4),
          editTasks: Math.round(agySessions * 0.6),
          verifyAttemptedAfterLastEditTasks: 0,
          verifyPassedAfterLastEditTasks: 0,
          verifyUnknownOutcomeTasks: 0,
          tokenTurns: 74,
          cacheReadRatio: 0.66,
          tokenVolumeBucket: null,
          spectrumCounts: { feature: 50, debug: 45, testVerify: 18, refactor: 12, designReview: 35, unclassified: 10 },
        },
        harness: {
          instructionFiles: 0,
          instructionTypes: [],
          customSkills: 3,
          mcpCategories: ["docs"],
          mcpRegistrations: 1,
          hooks: 0,
          plugins: 0,
        },
        coverage: { ...ZERO_COVERAGE },
      },
      {
        id: "cursor",
        telemetryLevel: "metadata_only",
        detected: true,
        reasonCode: "metadata_only_sqlite",
        sessions: 14,
        dailySessions: [],
        modes: ["composer", "rules"],
        modelTiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" },
        observed: {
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
          spectrumCounts: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
        },
        harness: {
          instructionFiles: 1,
          instructionTypes: [".cursor/rules"],
          customSkills: 0,
          mcpCategories: [],
          mcpRegistrations: 0,
          hooks: 0,
          plugins: 0,
        },
        coverage: { ...ZERO_COVERAGE },
      },
      ...(["gemini-cli", "opencode", "copilot", "windsurf"] as const).map((id): ToolSubmission => ({
        id,
        telemetryLevel: "absent",
        detected: false,
        reasonCode: "not_installed",
        sessions: 0,
        dailySessions: [],
        modes: [],
        modelTiers: { frontier: 0, balanced: 0, fast: 0, unknown: 0, unit: "none" },
        observed: {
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
          spectrumCounts: { feature: 0, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
        },
        harness: {
          instructionFiles: 0,
          instructionTypes: [],
          customSkills: 0,
          mcpCategories: [],
          mcpRegistrations: 0,
          hooks: 0,
          plugins: 0,
        },
        coverage: { ...ZERO_COVERAGE },
      })),
    ],
  };
}

export function buildSyntheticDemoPayload(): PayloadV2 {
  return reduceSubmissionV2(buildSyntheticDemoSubmission());
}

export { bucketTokenVolume };
