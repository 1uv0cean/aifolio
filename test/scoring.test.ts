import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSyntheticDemoPayload,
  buildSyntheticDemoSubmission,
  largestRemainderPercents,
  reduceSubmissionV2,
} from "../src/reducer.js";
import { ALL_TOOL_IDS, PayloadV2Schema, SubmissionV2Schema, type ToolId } from "../src/schema.js";

describe("V2 schema, reducer, demo consistency & golden vectors", () => {
  it("conserves exact 100% totals with largest-remainder rounding (P1-10)", () => {
    expect(largestRemainderPercents([0, 1, 1, 1, 3])).toEqual([0, 17, 17, 16, 50]);
    expect(largestRemainderPercents([0, 1, 1, 1, 3]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(largestRemainderPercents([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(largestRemainderPercents([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("generates a mathematically self-consistent synthetic demo through the reducer (P0-1)", () => {
    const sub = buildSyntheticDemoSubmission();
    const payload = buildSyntheticDemoPayload();
    expect(payload.provenance).toBe("synthetic_demo");
    expect(payload.overallScore).not.toBeNull();
    expect(payload.tools.reduce((a, t) => a + t.share, 0)).toBe(100);
    const sp = payload.spectrum;
    expect(sp.feature + sp.debug + sp.testVerify + sp.refactor + sp.designReview).toBe(100);

    // Re-running reducer yields identical contentDigest
    expect(reduceSubmissionV2(sub).contentDigest).toBe(payload.contentDigest);
    expect(payload.eligibility.excludedMetadataTools).toEqual(["cursor"]);

    // Verify metadata-only cursor contributes 0 behavioral observations
    const withCursor = reduceSubmissionV2(sub);
    const withoutCursor = reduceSubmissionV2(sub, { excludeTools: ["cursor"] });
    expect(withCursor.axes.agentic).toEqual(withoutCursor.axes.agentic);
    expect(withCursor.axes.efficiency).toEqual(withoutCursor.axes.efficiency);
    expect(withCursor.axes.spectrum).toEqual(withoutCursor.axes.spectrum);
  });

  it("returns insufficient_evidence and overallScore=null when direct telemetry is sparse (P1-6)", () => {
    const sub = buildSyntheticDemoSubmission();
    // Keep only metadata_only cursor -> zero direct telemetry!
    const metaOnly = {
      ...sub,
      tools: sub.tools.filter((t) => t.id === "cursor"),
    };
    const p = reduceSubmissionV2(metaOnly);
    expect(p.overallScore).toBeNull();
    expect(p.archetype).toBe("insufficient_evidence");
    expect(p.axes.agentic.score).toBeNull();
    expect(p.axes.efficiency.score).toBeNull();
    expect(p.axes.spectrum.score).toBeNull();
    expect(p.axes.consistency.score).toBeNull();
  });

  it("guarantees exact subset parity across ALL 256 8-tool exclusion masks (P0-3)", () => {
    const baseSub = buildSyntheticDemoSubmission();
    for (let mask = 0; mask < 256; mask++) {
      const excluded: ToolId[] = [];
      ALL_TOOL_IDS.forEach((id, bit) => {
        if ((mask & (1 << bit)) !== 0) excluded.push(id);
      });
      const reducedFromFull = reduceSubmissionV2(baseSub, { excludeTools: excluded });
      const filteredTools = baseSub.tools.filter((t) => !excluded.includes(t.id));
      if (filteredTools.length === 0) {
        expect(reducedFromFull.totalSessions).toBe(0);
        expect(reducedFromFull.overallScore).toBeNull();
        continue;
      }
      const reducedFromSubset = reduceSubmissionV2({ ...baseSub, tools: filteredTools });
      expect(reducedFromFull.contentDigest).toBe(reducedFromSubset.contentDigest);
      expect(reducedFromFull).toEqual(reducedFromSubset);
    }
  });

  it("rejects all R1 invalid submission variants (P0-2)", () => {
    const valid = buildSyntheticDemoSubmission();
    const clones = (): Record<string, unknown> => structuredClone(valid) as unknown as Record<string, unknown>;

    const invalids: Array<[string, Record<string, unknown>]> = [
      ["extra_root_key", { ...clones(), injected: true }],
      ["bad_schema_version", { ...clones(), schemaVersion: 1 }],
      ["bad_cli_version", { ...clones(), cliVersion: "not-semver" }],
      ["impossible_date", { ...clones(), windowEnd: "2026-02-30" }],
      ["bad_privacy_flag", { ...clones(), privacy: { ...valid.privacy, promptsIncluded: true } }],
      ["duplicate_tool_id", { ...clones(), tools: [valid.tools[0], valid.tools[0]] }],
      ["missing_harness", (() => { const c = clones(); delete (c.tools as Array<Record<string, unknown>>)[0].harness; return c; })()],
      ["bad_mode_enum", (() => { const c = clones(); (c.tools as Array<Record<string, unknown>>)[0].modes = ["arbitrary"]; return c; })()],
      ["email_in_tool", (() => { const c = clones(); (c.tools as Array<Record<string, unknown>>)[0].note = "a@b.com"; return c; })()],
      ["metadata_tool_fabricated_calls", (() => {
        const c = clones();
        const cur = (c.tools as Array<Record<string, unknown>>).find((t) => t.id === "cursor")!;
        (cur.observed as Record<string, unknown>).toolCalls = 10;
        return c;
      })()],
      ["session_daily_mismatch", (() => {
        const c = clones();
        (c.tools as Array<Record<string, unknown>>)[0].sessions = 9999;
        return c;
      })()],
      ["verify_exceeds_edits", (() => {
        const c = clones();
        const obs = (c.tools as Array<Record<string, unknown>>)[0].observed as Record<string, unknown>;
        obs.verifyAttemptedAfterLastEditTasks = Number(obs.editTasks) + 5;
        return c;
      })()],
      ["token_bucket_when_hidden", (() => {
        const c = clones();
        const obs = (c.tools as Array<Record<string, unknown>>)[0].observed as Record<string, unknown>;
        obs.tokenVolumeBucket = "1M-10M";
        return c;
      })()],
    ];

    for (const [name, bad] of invalids) {
      const parsed = SubmissionV2Schema.safeParse(bad);
      expect(parsed.success, `variant '${name}' must be rejected`).toBe(false);
    }

    // Also emit golden-vectors.json for Wave 2 parity tests in C:\Projects\hyerok
    const demoPayload = buildSyntheticDemoPayload();
    expect(PayloadV2Schema.safeParse(demoPayload).success).toBe(true);
    const outPath = path.resolve(process.cwd(), "test", "golden-vectors.json");
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          demoSubmission: valid,
          demoPayload,
          maskedWithoutCursor: reduceSubmissionV2(valid, { excludeTools: ["cursor"] }),
          maskedWithoutClaude: reduceSubmissionV2(valid, { excludeTools: ["claude-code"] }),
          invalidSubmissions: invalids.map(([name, data]) => ({ name, data })),
        },
        null,
        2
      ),
      "utf8"
    );
  });
});
