import { describe, expect, it } from "vitest";
import { buildSyntheticDemoPayload } from "../src/reducer.js";
import { renderBadgeSvg } from "../src/render/badge.js";
import { renderPortfolioHtml } from "../src/render/html.js";
import { formatTerminalSummary } from "../src/terminal.js";

describe("rendering & honest provenance wording (P0-1, P2-3, P2-4)", () => {
  it("never claims 'Local Scan Verified' in HTML, badge, or terminal", () => {
    const demo = buildSyntheticDemoPayload();
    const html = renderPortfolioHtml(demo, { lang: "en" });
    const badge = renderBadgeSvg(demo);
    const term = formatTerminalSummary(demo, 1200);

    expect(html).not.toMatch(/Local Scan Verified/i);
    expect(html).toContain("Synthetic Demo");
    expect(html).toContain('<dialog id="jsonDialog"');
    expect(html).toContain('aria-pressed=');
    expect(html).toContain('id="aifolio-data" type="application/json"');
    expect(html).toContain("What This Developer Excels At");
    expect(html).toContain("afg");
    expect(html).not.toContain("* 1.5");

    expect(badge).toContain("demo");
    expect(badge).toMatch(/^<svg /);

    expect(term).toContain("Synthetic Demo");
    expect(term).not.toMatch(/Verified/i);

    const selfTerm = formatTerminalSummary({ ...demo, provenance: "self_reported_local_scan" }, 1200);
    expect(selfTerm).toContain("Self-reported local scan");
    expect(selfTerm).not.toMatch(/Verified/i);
  });

  it("renders honest N/A composite for insufficient evidence", () => {
    const sparse = { ...buildSyntheticDemoPayload(), overallScore: null, archetype: "insufficient_evidence" as const };
    const badge = renderBadgeSvg(sparse);
    const term = formatTerminalSummary(sparse, 500);
    expect(badge).toContain("N/A");
    expect(term).toContain("N/A");
  });
});
