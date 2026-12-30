import { describe, expect, it } from "vitest";
import { createEmptySignal } from "../src/adapters/types.js";
import { renderBadgeSvg } from "../src/render/badge.js";
import { renderPortfolioHtml } from "../src/render/html.js";
import { computePortfolio } from "../src/scoring.js";

describe("renderers", () => {
  it("renders valid self-contained HTML with valid JS and SVG badge", () => {
    const claude = createEmptySignal("claude-code", "Claude Code", "CLI");
    claude.detected = true;
    claude.sessions = 12;
    claude.harness.instructionFiles = 2;
    claude.harness.instructionTypes = ["CLAUDE.md"];
    claude.harness.mcpCategories = ["git"];
    claude.harness.mcpCount = 1;
    claude.activeDates["2026-12-29"] = 3;

    const payload = computePortfolio([claude], { window: "180d" });
    const html = renderPortfolioHtml(payload, { lang: "en", displayName: "Test Dev", handle: "test-dev" });
    const svg = renderBadgeSvg(payload);

    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Inspect Anonymized JSON");
    expect(html).toContain("aifolio");
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    // Ensure embedded JS parses cleanly
    expect(() => new Function(scriptMatch![1])).not.toThrow();

    expect(svg).toContain("<svg");
    expect(svg).toContain(`${payload.overallScore}/100`);
    expect(svg).toContain("</svg>");
  });
});
