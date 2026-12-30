import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSyntheticDemoPayload,
  buildSyntheticDemoSubmission,
  largestRemainderPercents,
  reduceSubmissionV2,
  serializeCanonicalPayload,
} from "../src/reducer.js";
import { ALL_TOOL_IDS, PayloadV2Schema, SubmissionV2Schema, type ToolId } from "../src/schema.js";

const GOLDEN = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), "test", "golden-vectors.json"), "utf8")
) as {
  demoSubmission: unknown;
  demoPayload: Record<string, unknown>;
  demoCanonicalBytes: string;
  maskedWithoutCursor: Record<string, unknown>;
  maskedWithoutClaude: Record<string, unknown>;
  invalidSubmissions: Array<{ name: string; data: unknown }>;
};

describe("V2.1 schema, reducer, golden parity & scoring invariants (read-only)", () => {
  it("conserves exact 100% totals with largest-remainder rounding (P1-10)", () => {
    expect(largestRemainderPercents([0, 1, 1, 1, 3])).toEqual([0, 17, 17, 16, 50]);
    expect(largestRemainderPercents([0, 1, 1, 1, 3]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(largestRemainderPercents([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(largestRemainderPercents([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("matches golden canonical bytes and isolates metadata-only tools from scores (P0-1, P0-7)", () => {
    const sub = buildSyntheticDemoSubmission();
    const payload = buildSyntheticDemoPayload();
    expect(PayloadV2Schema.safeParse(payload).success).toBe(true);
    expect(serializeCanonicalPayload(payload)).toBe(GOLDEN.demoCanonicalBytes);
    expect(payload).toEqual(GOLDEN.demoPayload);
    expect(reduceSubmissionV2(GOLDEN.demoSubmission, { excludeTools: ["cursor"] })).toEqual(GOLDEN.maskedWithoutCursor);
    expect(reduceSubmissionV2(GOLDEN.demoSubmission, { excludeTools: ["claude-code"] })).toEqual(GOLDEN.maskedWithoutClaude);

    // Direct shares sum to 100; metadata_only cursor gets 0 share and NEVER alters harness/overall/archetype!
    const withCursor = reduceSubmissionV2(sub);
    const withoutCursor = reduceSubmissionV2(sub, { excludeTools: ["cursor"] });
    const cursorRow = withCursor.tools.find((t) => t.id === "cursor")!;
    expect(cursorRow.share).toBe(0);
    expect(withCursor.totalSessions).toBe(withCursor.directSessions);
    expect(withCursor.metadataSessions).toBe(14);
    expect(withCursor.axes.harness).toEqual(withoutCursor.axes.harness);
    expect(withCursor.overallScore).toBe(withoutCursor.overallScore);
    expect(withCursor.archetype).toBe(withoutCursor.archetype);
    expect(withCursor.activity).toEqual(withoutCursor.activity);
    expect(withCursor.inventoryHarness.instructionFiles).toBe(1);
    expect(withoutCursor.inventoryHarness.instructionFiles).toBe(0);
  });

  it("withholds composite on sparse evidence and preserves verification monotonicity (P1-6)", () => {
    const base = buildSyntheticDemoSubmission();
    // 1 task, 1 token turn, 1 classified event over 160 sessions -> must return null overallScore!
    const sparse = structuredClone(base);
    const claude = sparse.tools.find((t) => t.id === "claude-code")!;
    claude.observed = {
      available: true,
      tasks: 1,
      toolCalls: 1,
      planModeTasks: 0,
      subagentParentTasks: 0,
      childSubagentRuns: 0,
      editTasks: 0,
      verifyAttemptedAfterLastEditTasks: 0,
      verifyPassedAfterLastEditTasks: 0,
      verifyUnknownOutcomeTasks: 0,
      tokenTurns: 1,
      cacheReadRatio: 0.9,
      tokenVolumeBucket: null,
      spectrumCounts: { feature: 1, debug: 0, testVerify: 0, refactor: 0, designReview: 0, unclassified: 0 },
    };
    sparse.tools = [claude];
    const sp = reduceSubmissionV2(sparse);
    expect(sp.overallScore).toBeNull();
    expect(sp.archetype).toBe("insufficient_evidence");
    expect(sp.axes.agentic.score).toBeNull();
    expect(sp.axes.efficiency.score).toBeNull();
    expect(sp.axes.spectrum.score).toBeNull();

    // Monotonicity: changing unknown -> passed MUST NOT decrease agenticScore!
    const monoBase = structuredClone(base);
    const mc = monoBase.tools.find((t) => t.id === "claude-code")!;
    mc.observed.verifyAttemptedAfterLastEditTasks = 10;
    mc.observed.verifyPassedAfterLastEditTasks = 0;
    mc.observed.verifyUnknownOutcomeTasks = 10;
    monoBase.tools = [mc];
    const allUnknown = reduceSubmissionV2(monoBase);
    expect(allUnknown.axes.agentic.score).toBeNull(); // withheld when <80% outcome coverage!

    mc.observed.verifyPassedAfterLastEditTasks = 8;
    mc.observed.verifyUnknownOutcomeTasks = 2;
    const eightPassed = reduceSubmissionV2(monoBase);
    mc.observed.verifyPassedAfterLastEditTasks = 9;
    mc.observed.verifyUnknownOutcomeTasks = 1;
    const ninePassed = reduceSubmissionV2(monoBase);
    expect(eightPassed.axes.agentic.score).not.toBeNull();
    expect(ninePassed.axes.agentic.score!).toBeGreaterThanOrEqual(eightPassed.axes.agentic.score!);
  });

  it("guarantees exact subset parity across ALL 256 masks (empty tools: [] on mask 255) and hides coverage (P0-3)", () => {
    const baseSub = buildSyntheticDemoSubmission();
    for (let mask = 0; mask < 256; mask++) {
      const excluded: ToolId[] = [];
      ALL_TOOL_IDS.forEach((id, bit) => {
        if ((mask & (1 << bit)) !== 0) excluded.push(id);
      });
      const reducedFromFull = reduceSubmissionV2(baseSub, { excludeTools: excluded });
      const filteredTools = baseSub.tools.filter((t) => !excluded.includes(t.id));
      if (filteredTools.length === 0) {
        expect(reducedFromFull.tools).toEqual([]);
        expect(reducedFromFull.totalSessions).toBe(0);
        expect(reducedFromFull.overallScore).toBeNull();
        continue;
      }
      const reducedFromSubset = reduceSubmissionV2({ ...baseSub, tools: filteredTools });
      expect(serializeCanonicalPayload(reducedFromFull)).toBe(serializeCanonicalPayload(reducedFromSubset));
      expect(reducedFromFull.contentDigest).toBe(reducedFromSubset.contentDigest);
    }

    // Perturbing hidden Codex coverage MUST NOT alter digest or visible scanCoverage!
    const pert = structuredClone(baseSub);
    const codex = pert.tools.find((t) => t.id === "codex")!;
    codex.coverage.skippedArchives = 999;
    codex.coverage.skippedOversizedLines = 500;
    const r1 = reduceSubmissionV2(baseSub, { excludeTools: ["codex"] });
    const r2 = reduceSubmissionV2(pert, { excludeTools: ["codex"] });
    expect(r1.contentDigest).toBe(r2.contentDigest);
    expect(r1.scanCoverage).toEqual(r2.scanCoverage);

    // window="all" hiding Codex MUST derive windowStart strictly from visible Claude dates!
    const allSub = structuredClone(baseSub);
    allSub.window = "all";
    const cOld = allSub.tools.find((t) => t.id === "codex")!;
    const claudeStart = allSub.tools.find((t) => t.id === "claude-code")!.dailySessions[0].date;
    cOld.dailySessions[0].date = "2026-01-10";
    allSub.windowStart = "2026-01-10";
    const a1 = reduceSubmissionV2(allSub, { excludeTools: ["codex"] });
    const allPert = structuredClone(allSub);
    allPert.tools.find((t) => t.id === "codex")!.dailySessions[0].date = "2026-01-05";
    allPert.windowStart = "2026-01-05";
    const a2 = reduceSubmissionV2(allPert, { excludeTools: ["codex"] });
    expect(a1.windowStart).toBe(claudeStart);
    expect(a2.windowStart).toBe(claudeStart);
    expect(a1.contentDigest).toBe(a2.contentDigest);
  });

  it("withholds spectrum/composite on low classified ratio (9.6%) and unreadable >= directSessions (P1-6)", () => {
    const low = buildSyntheticDemoSubmission();
    const lc = low.tools.find((t) => t.id === "claude-code")!;
    lc.observed.toolCalls = 1458;
    lc.observed.spectrumCounts = {
      feature: 40,
      debug: 40,
      testVerify: 20,
      refactor: 20,
      designReview: 20,
      unclassified: 1318,
    };
    low.tools = [lc];
    const lr = reduceSubmissionV2(low);
    expect(lr.axes.spectrum.score).toBeNull();
    expect(lr.overallScore).toBeNull();

    const unread = buildSyntheticDemoSubmission();
    const uc = unread.tools.find((t) => t.id === "claude-code")!;
    uc.coverage.skippedUnreadable = uc.sessions;
    unread.tools = [uc];
    const ur = reduceSubmissionV2(unread);
    expect(ur.overallScore).toBeNull();
    expect(ur.archetype).toBe("insufficient_evidence");
  });

  it("rejects all 29 golden invalid variants (13 R1 + 10 R2 + 6 R3 cross-field invariants)", () => {
    expect(GOLDEN.invalidSubmissions.length).toBe(29);
    for (const entry of GOLDEN.invalidSubmissions) {
      const parsed = SubmissionV2Schema.safeParse(entry.data);
      expect(parsed.success, `variant '${entry.name}' must be rejected`).toBe(false);
    }
  });
});
