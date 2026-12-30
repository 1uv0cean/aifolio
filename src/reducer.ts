import { assertPrivacyClean, bucketTokenVolume, computeContentDigest } from "./privacy.js";
import {
  CLI_VERSION,
  METHODOLOGY_VERSION,
  MIN_DIRECT_DAYS_FOR_SCORE,
  MIN_DIRECT_SESSIONS_FOR_SCORE,
  PayloadV2Schema,
  SCHEMA_VERSION,
  SubmissionV2Schema,
  TOOL_CATALOG,
  type ActivityBucket,
  type ArchetypeId,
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

/**
 * Largest-remainder rounding guaranteeing integer percentages sum to exact 100
 * (or all 0 when the sum of inputs is 0). Deterministic tie-break by index.
 */
export function largestRemainderPercents(counts: readonly number[]): number[] {
  const total = counts.reduce((acc, c) => acc + Math.max(0, c), 0);
  if (total <= 0) return counts.map(() => 0);

  const exact = counts.map((c, idx) => {
    const raw = (Math.max(0, c) / total) * 100;
    const floored = Math.floor(raw);
    return { idx, floored, rem: raw - floored };
  });

  let remaining = 100 - exact.reduce((acc, e) => acc + e.floored, 0);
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
  const gridDays = 182; // 26 weeks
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

  // Active days & streaks strictly over observed dates in [windowStart, windowEnd].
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

  // Current streak allows today (the last day) to still be in progress.
  let streakDays = 0;
  for (let i = orderedDates.length - 1; i >= 0; i--) {
    if (orderedDates[i].sessions > 0) streakDays += 1;
    else if (i === orderedDates.length - 1) continue;
    else break;
  }

  // Only compare equal observed halves when the window covers at least 28 days and both halves have activity.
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
    unit: "unique_sessions_started",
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

/**
 * Pure deterministic reducer from validated SubmissionV2 to closed PayloadV2.
 * Excluded tools are completely removed BEFORE calculating any count, share,
 * bucket, harness field, axis score, overall score, or contentDigest.
 */
export function reduceSubmissionV2(rawSubmission: unknown, opts: ReduceOptions = {}): PayloadV2 {
  const submission: SubmissionV2 = SubmissionV2Schema.parse(rawSubmission);
  const excludeSet = new Set<ToolId>(opts.excludeTools ?? []);

  // Reconstruct visible tool list strictly from catalog without leaking excluded tool IDs.
  const visibleTools: ToolSubmission[] = submission.tools.filter((t) => !excludeSet.has(t.id));

  // If every submitted tool was excluded, emit an honest absent placeholder for UI rendering.
  const effectiveTools: ToolSubmission[] =
    visibleTools.length > 0
      ? visibleTools
      : [
          {
            id: "claude-code",
            telemetryLevel: "absent",
            detected: false,
            reasonCode: "no_activity_in_window",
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
              instructionFiles: 0,
              instructionTypes: [],
              customSkills: 0,
              mcpCategories: [],
              mcpRegistrations: 0,
              hooks: 0,
              plugins: 0,
            },
          },
        ];

  const sortedTools = [...effectiveTools].sort((a, b) => {
    if (a.detected !== b.detected) return a.detected ? -1 : 1;
    if (a.telemetryLevel === "direct" && b.telemetryLevel !== "direct") return -1;
    if (a.telemetryLevel !== "direct" && b.telemetryLevel === "direct") return 1;
    if (b.sessions !== a.sessions) return b.sessions - a.sessions;
    return a.id.localeCompare(b.id);
  });

  const totalSessions = sortedTools.reduce((sum, t) => sum + t.sessions, 0);
  const directToolsList = sortedTools.filter((t) => t.telemetryLevel === "direct");
  const directActiveTools = directToolsList.filter((t) => t.sessions > 0);
  const metadataOnlyToolsList = sortedTools.filter((t) => t.telemetryLevel === "metadata_only");
  const directSessions = directToolsList.reduce((sum, t) => sum + t.sessions, 0);
  const detectedToolCount = sortedTools.filter((t) => t.detected).length;

  // Shares computed with largest-remainder so visible shares sum to exact 100 (or 0).
  const toolShares = largestRemainderPercents(sortedTools.map((t) => t.sessions));

  // Harness aggregation across visible tools only (dedup enums).
  const instructionTypes = new Set<string>();
  const mcpCategories = new Set<McpCategory>();
  let instructionFiles = 0;
  let customSkills = 0;
  let mcpRegistrations = 0;
  let hooks = 0;
  let plugins = 0;

  // Direct-telemetry aggregates ONLY (zero contribution from metadata_only/config_only/absent).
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

  // Model tier counts (prefer turn-level if any direct tool provides turn-level units, avoiding mixed units!).
  const turnUnitTools = directToolsList.filter((t) => t.modelTiers.unit === "turn");
  const tierSourceTools = turnUnitTools.length > 0 ? turnUnitTools : directToolsList.filter((t) => t.modelTiers.unit === "session");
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

  const dailyCounts = new Map<string, number>();
  const directDailyCounts = new Map<string, number>();

  for (const t of sortedTools) {
    t.harness.instructionTypes.forEach((it) => instructionTypes.add(it));
    t.harness.mcpCategories.forEach((mc) => mcpCategories.add(mc));
    instructionFiles += t.harness.instructionFiles;
    customSkills += t.harness.customSkills;
    mcpRegistrations += t.harness.mcpRegistrations;
    hooks += t.harness.hooks;
    plugins += t.harness.plugins;

    for (const d of t.dailySessions) {
      dailyCounts.set(d.date, (dailyCounts.get(d.date) ?? 0) + d.sessions);
      if (t.telemetryLevel === "direct") {
        directDailyCounts.set(d.date, (directDailyCounts.get(d.date) ?? 0) + d.sessions);
      }
    }

    if (t.telemetryLevel !== "direct" || !t.observed.available) continue;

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

  const activity = buildActivityFromDaily(dailyCounts, submission.windowStart, submission.windowEnd);
  const directActivity = buildActivityFromDaily(directDailyCounts, submission.windowStart, submission.windowEnd);

  // Axis 1: Harness & Environment Design (25%) — structural verified nonempty config counts
  const harnessAvailable =
    instructionFiles > 0 || customSkills > 0 || mcpRegistrations > 0 || hooks > 0 || plugins > 0;
  const harnessScore = harnessAvailable
    ? clamp(
        Math.min(28, instructionFiles * 5 + instructionTypes.size * 4) +
          Math.min(24, customSkills * 4) +
          Math.min(28, mcpCategories.size * 7 + Math.min(8, mcpRegistrations)) +
          Math.min(20, hooks * 6 + plugins * 2)
      )
    : null;

  // Axis 2: Agentic Depth & Verification Discipline (25%) — direct telemetry ONLY, NO volume bonus gaming
  const agenticAvailable = tasks > 0;
  const avgSteps = tasks > 0 ? Math.round((totalToolCalls / tasks) * 100) / 100 : null;
  const planRatio = tasks > 0 ? round3(planModeTasks / tasks) : null;
  const subagentParentRatio = tasks > 0 ? round3(subagentParentTasks / tasks) : null;
  const verifyAttemptedRatio = editTasks > 0 ? round3(verifyAttempted / editTasks) : null;
  const verifyPassedRatio = editTasks > 0 ? round3(verifyPassed / editTasks) : null;
  const verifyOutcomeKnown = verifyAttempted - verifyUnknown;
  const verifyOutcomeCoveragePct =
    verifyAttempted > 0 ? clamp((verifyOutcomeKnown / verifyAttempted) * 100) : null;

  // Score rewards planning, parent-level delegation, and verification after the FINAL edit
  // (using passed ratio when outcomes are known, or discounted attempted signal otherwise).
  const effectiveVerifySignal =
    editTasks > 0
      ? verifyOutcomeKnown > 0
        ? verifyPassed / editTasks
        : (verifyAttempted / editTasks) * 0.7
      : 0;
  const agenticScore = agenticAvailable
    ? clamp(
        Math.min(25, ((avgSteps ?? 0) / 10) * 25) +
          Math.min(20, ((planRatio ?? 0) / 0.35) * 20) +
          Math.min(20, ((subagentParentRatio ?? 0) / 0.25) * 20) +
          Math.min(35, (effectiveVerifySignal / 0.65) * 35)
      )
    : null;

  // Axis 3: Context Efficiency (20%) — observed cache-read ratio ONLY (NO fabricated 35 base / focus heuristic!)
  const tokenDataAvailable = tokenTurnsTotal > 0;
  const cacheHitRatio = tokenDataAvailable ? round3(weightedCacheSum / tokenTurnsTotal) : null;
  const efficiencyScore =
    tokenDataAvailable && cacheHitRatio !== null ? clamp((cacheHitRatio / 0.85) * 100) : null;

  const knownTiers = frontier + balanced + fast;
  const tierPcts = knownTiers > 0 ? largestRemainderPercents([frontier, balanced, fast]) : null;

  // Axis 4: Engineering Work Spectrum (15%) — direct classified events only (NO Git credit, NO metadata heuristics!)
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
  const spectrumAvailable = classifiedTotal > 0;
  const unroundedProbs = classifiedCounts.map((c) => (classifiedTotal > 0 ? c / classifiedTotal : 0)).filter((p) => p > 0);
  const entropy = unroundedProbs.reduce((acc, p) => acc - p * Math.log(p), 0);
  const normalizedEntropy = Math.log(5) > 0 ? entropy / Math.log(5) : 0;
  const spectrumScore = spectrumAvailable
    ? clamp(
        Math.min(68, normalizedEntropy * 68) +
          Math.min(32, spectrum.testVerify * 1.2 + spectrum.debug * 0.45 + spectrum.refactor * 0.55)
      )
    : null;

  // Axis 5: Consistency & Active Rhythm (15%) — direct sessions/days ONLY (NO hybrid bonus!)
  const consistencyAvailable = directSessions > 0;
  const consistencyScore = consistencyAvailable
    ? clamp(
        Math.min(50, (directActivity.activeDays / 60) * 50) +
          Math.min(25, (directActivity.longestStreak / 14) * 25) +
          Math.min(25, directActiveTools.length * 8.5)
      )
    : null;

  const availableAxesCount = [
    harnessScore !== null,
    agenticScore !== null,
    efficiencyScore !== null,
    spectrumScore !== null,
    consistencyScore !== null,
  ].filter(Boolean).length;

  let insufficientReason: PayloadV2["eligibility"]["insufficientReason"] = "none";
  if (directSessions < MIN_DIRECT_SESSIONS_FOR_SCORE) {
    insufficientReason = "insufficient_direct_sessions";
  } else if (directActivity.activeDays < MIN_DIRECT_DAYS_FOR_SCORE) {
    insufficientReason = "insufficient_active_days";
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
    windowStart: submission.windowStart,
    windowEnd: submission.windowEnd,
    generatedAt: submission.generatedAt,
    privacy: {
      promptsIncluded: false,
      sourceCodeIncluded: false,
      repoNamesIncluded: false,
      costAndTokensHidden: submission.privacy.costAndTokensHidden,
      mcpNamesAnonymized: true,
    },
    scanCoverage: submission.scanCoverage,
    eligibility: {
      compositeEligible,
      minDirectSessions: MIN_DIRECT_SESSIONS_FOR_SCORE,
      minDirectActiveDays: MIN_DIRECT_DAYS_FOR_SCORE,
      directSessions,
      directActiveDays: directActivity.activeDays,
      availableAxesCount,
      excludedMetadataTools: metadataOnlyToolsList.map((t) => t.id),
      insufficientReason,
    },
    archetype,
    overallScore,
    totalSessions,
    directSessions,
    detectedToolCount,
    totalAdapters: 8,
    axes: {
      harness: {
        score: harnessScore,
        available: harnessAvailable,
        evidence: {
          instructionFiles,
          customSkills,
          mcpCategories: ([...mcpCategories].sort() as McpCategory[]),
          mcpRegistrations,
          hooks,
          plugins,
        },
      },
      agentic: {
        score: agenticScore,
        available: agenticAvailable,
        evidence: {
          observedTasks: tasks,
          avgStepsPerTask: avgSteps,
          planModePct: planRatio !== null ? clamp(planRatio * 100) : null,
          subagentParentPct: subagentParentRatio !== null ? clamp(subagentParentRatio * 100) : null,
          childSubagentRuns,
          verifyAttemptedPct: verifyAttemptedRatio !== null ? clamp(verifyAttemptedRatio * 100) : null,
          verifyPassedPct: editTasks > 0 && verifyOutcomeKnown > 0 ? clamp((verifyPassed / editTasks) * 100) : null,
          verifyOutcomeCoveragePct,
        },
      },
      efficiency: {
        score: efficiencyScore,
        available: tokenDataAvailable,
        evidence: {
          cacheHitPct: cacheHitRatio !== null ? clamp(cacheHitRatio * 100) : null,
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
          testVerifyPct: spectrumAvailable ? spectrum.testVerify : null,
          debugRefactorPct: spectrumAvailable ? spectrum.debug + spectrum.refactor : null,
        },
      },
      consistency: {
        score: consistencyScore,
        available: consistencyAvailable,
        evidence: {
          directTools: directActiveTools.length,
          metadataOnlyTools: metadataOnlyToolsList.length,
          directActiveDays: directActivity.activeDays,
          longestStreak: directActivity.longestStreak,
          trendComparable: directActivity.trendComparable,
          trendDeltaPct: directActivity.trendDeltaPct,
        },
      },
    },
    tools: sortedTools.map((t, i) => ({
      id: t.id,
      name: TOOL_CATALOG[t.id].name,
      kind: TOOL_CATALOG[t.id].kind,
      telemetryLevel: t.telemetryLevel,
      detected: t.detected,
      reasonCode: t.reasonCode,
      sessions: t.sessions,
      share: toolShares[i],
      activeDays: t.dailySessions.length,
      modes: [...t.modes].sort(),
      modelTiers: t.modelTiers,
      ...(t.skippedArchives !== undefined ? { skippedArchives: t.skippedArchives } : {}),
    })),
    spectrum,
    efficiency: {
      cacheHitRatio,
      verifyAttemptedRatio,
      verifyPassedRatio: editTasks > 0 && verifyOutcomeKnown > 0 ? verifyPassedRatio : null,
      avgStepsPerTask: avgSteps,
      tokenDataAvailable,
      totalTokensBucket: submission.privacy.costAndTokensHidden ? null : combineBuckets(tokenBuckets),
    },
    harness: {
      instructionFiles,
      instructionTypes: ([...instructionTypes].sort() as PayloadV2["harness"]["instructionTypes"]),
      customSkills,
      mcpCategories: ([...mcpCategories].sort() as McpCategory[]),
      mcpRegistrations,
      hooks,
      plugins,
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

/**
 * Generates a mathematically consistent synthetic demo using the exact same V2 reducer.
 */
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
    scanCoverage: {
      truncated: false,
      skippedUnreadable: 0,
      skippedSymlinks: 0,
      skippedOversizedLines: 0,
      skippedArchives: 0,
      undatedRecords: 0,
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
          toolCalls: codexSessions * 7,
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
      })),
    ],
  };
}

export function buildSyntheticDemoPayload(): PayloadV2 {
  return reduceSubmissionV2(buildSyntheticDemoSubmission());
}

export { bucketTokenVolume };
