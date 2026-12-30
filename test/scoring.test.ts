import { describe, expect, it } from "vitest";
import { createEmptySignal } from "../src/adapters/types.js";
import { assertPrivacyClean } from "../src/privacy.js";
import { computePortfolio } from "../src/scoring.js";

describe("scoring engine", () => {
  it("produces a valid, privacy-clean PayloadV1 with harness architect archetype", () => {
    const claude = createEmptySignal("claude-code", "Claude Code", "CLI");
    claude.detected = true;
    claude.sessions = 40;
    claude.modes = ["Agentic", "Plan", "MCP", "Subagent"];
    claude.modelTiers = { frontier: 12, balanced: 18, fast: 10 };
    claude.tokenUsage = {
      available: true,
      inputTokens: 20_000,
      cacheReadTokens: 80_000,
      cacheCreationTokens: 0,
      outputTokens: 15_000,
    };
    claude.agentic = {
      tasks: 40,
      totalToolCalls: 360,
      planModeTasks: 18,
      subagentTasks: 14,
      editTasks: 30,
      verifyAfterEditTasks: 24,
      focusedSessions: 32,
      totalSessionCountForFocus: 40,
    };
    claude.spectrum = { feature: 12, debug: 8, testVerify: 10, refactor: 5, designReview: 5 };
    claude.harness = {
      instructionFiles: 6,
      instructionTypes: ["CLAUDE.md"],
      customSkills: 5,
      mcpCategories: ["git", "database", "browser", "docs"],
      mcpCount: 5,
      hooks: 3,
      plugins: 2,
    };
    for (let i = 0; i < 30; i++) {
      const d = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
      claude.activeDates[d] = 2;
    }

    const cursor = createEmptySignal("cursor", "Cursor", "IDE");
    cursor.detected = true;
    cursor.sessions = 10;
    cursor.modes = ["Composer", "Rules"];
    cursor.modelTiers = { frontier: 0, balanced: 10, fast: 0 };
    cursor.activeDates["2026-12-28"] = 3;

    const payload = computePortfolio([claude, cursor], {
      window: "180d",
      now: new Date("2026-12-30T12:00:00Z"),
    });

    expect(payload.overallScore).toBeGreaterThanOrEqual(75);
    expect(payload.totalSessions).toBe(50);
    expect(payload.detectedToolCount).toBe(2);
    expect(payload.totalAdapters).toBe(8);
    expect(payload.axes.efficiency.evidence.cacheHitPct).toBe(80);
    expect(payload.axes.harness.score).toBe(96);
    expect(payload.privacy.promptsIncluded).toBe(false);
    expect(payload.privacy.costAndTokensHidden).toBe(true);
    expect(payload.efficiency.totalTokensBucket).toBeUndefined();
    expect(payload.activity.buckets.length).toBe(182);
    expect(assertPrivacyClean(payload).ok).toBe(true);
  });

  it("handles zero detected tools cleanly without NaN or errors", () => {
    const empty = createEmptySignal("claude-code", "Claude Code", "CLI");
    const payload = computePortfolio([empty], { window: "90d" });
    expect(payload.overallScore).toBe(0);
    expect(payload.archetype).toBe("emerging_builder");
    expect(payload.efficiency.cacheHitRatio).toBeNull();
    expect(assertPrivacyClean(payload).ok).toBe(true);
  });

  it("includes coarse token bucket only when showCost is true", () => {
    const claude = createEmptySignal("claude-code", "Claude Code", "CLI");
    claude.detected = true;
    claude.sessions = 5;
    claude.tokenUsage = {
      available: true,
      inputTokens: 500_000,
      cacheReadTokens: 1_500_000,
      cacheCreationTokens: 0,
      outputTokens: 200_000,
    };
    const payload = computePortfolio([claude], { window: "180d", showCost: true });
    expect(payload.privacy.costAndTokensHidden).toBe(false);
    expect(payload.efficiency.totalTokensBucket).toBe("2M+");
  });

  it("does not award full tier-mix bonus for tiny (<5%) fast-tier samples", () => {
    const make = (fast: number) => {
      const s = createEmptySignal("claude-code", "Claude Code", "CLI");
      s.detected = true;
      s.sessions = 20;
      s.modelTiers = { frontier: 1000, balanced: 0, fast };
      s.tokenUsage = {
        available: true,
        inputTokens: 20_000,
        cacheReadTokens: 80_000,
        cacheCreationTokens: 0,
        outputTokens: 10_000,
      };
      s.agentic.focusedSessions = 10;
      s.agentic.totalSessionCountForFocus = 20;
      return computePortfolio([s], { window: "180d" });
    };
    const tinyMix = make(5); // 0.5% fast -> no full 24pt bonus
    const realMix = make(100); // 9% fast -> earns 24pt bonus
    expect(realMix.axes.efficiency.score).toBeGreaterThan(tinyMix.axes.efficiency.score);
  });
});
