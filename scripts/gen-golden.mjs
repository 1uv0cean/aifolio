import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSyntheticDemoPayload,
  buildSyntheticDemoSubmission,
  reduceSubmissionV2,
  serializeCanonicalPayload,
} from "../dist/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const valid = buildSyntheticDemoSubmission();
const clone = () => structuredClone(valid);

const invalidSubmissions = [
  // 13 R1 variants
  ["extra_root_key", { ...clone(), injected: true }],
  ["bad_schema_version", { ...clone(), schemaVersion: 1 }],
  ["bad_cli_version", { ...clone(), cliVersion: "not-semver" }],
  ["impossible_date", { ...clone(), windowEnd: "2026-02-30" }],
  ["bad_privacy_flag", { ...clone(), privacy: { ...valid.privacy, promptsIncluded: true } }],
  ["duplicate_tool_id", { ...clone(), tools: [valid.tools[0], valid.tools[0]] }],
  ["missing_harness", (() => { const c = clone(); delete c.tools[0].harness; return c; })()],
  ["bad_mode_enum", (() => { const c = clone(); c.tools[0].modes = ["arbitrary"]; return c; })()],
  ["email_in_tool", (() => { const c = clone(); c.tools[0].note = "a@b.com"; return c; })()],
  ["metadata_tool_fabricated_calls", (() => {
    const c = clone();
    const cur = c.tools.find((t) => t.id === "cursor");
    cur.observed.toolCalls = 10;
    return c;
  })()],
  ["session_daily_mismatch", (() => {
    const c = clone();
    c.tools[0].sessions = 9999;
    return c;
  })()],
  ["verify_exceeds_edits", (() => {
    const c = clone();
    const obs = c.tools[0].observed;
    obs.verifyAttemptedAfterLastEditTasks = obs.editTasks + 5;
    return c;
  })()],
  ["token_bucket_when_hidden", (() => {
    const c = clone();
    c.tools[0].observed.tokenVolumeBucket = "1M-10M";
    return c;
  })()],
  // 10 Codex R2 cross-field invariants
  ["window_span_mismatch_90d_on_180d_dates", { ...clone(), window: "90d" }],
  ["direct_tool_detected_false", (() => {
    const c = clone();
    c.tools[0].detected = false;
    return c;
  })()],
  ["tasks_exceed_sessions", (() => {
    const c = clone();
    c.tools[0].observed.tasks = c.tools[0].sessions + 1;
    return c;
  })()],
  ["unavailable_observed_with_nonzero_count", (() => {
    const c = clone();
    c.tools[0].observed.available = false;
    return c;
  })()],
  ["nondirect_tier_count", (() => {
    const c = clone();
    const cur = c.tools.find((t) => t.id === "cursor");
    cur.modelTiers.balanced = 1;
    return c;
  })()],
  ["nondirect_child_runs", (() => {
    const c = clone();
    const cur = c.tools.find((t) => t.id === "cursor");
    cur.observed.childSubagentRuns = 1;
    return c;
  })()],
  ["nondirect_token_turns", (() => {
    const c = clone();
    const cur = c.tools.find((t) => t.id === "cursor");
    cur.observed.tokenTurns = 5;
    return c;
  })()],
  ["absent_tool_with_daily_sessions", (() => {
    const c = clone();
    const absent = c.tools.find((t) => t.id === "windsurf");
    absent.dailySessions = [{ date: valid.windowEnd, sessions: 1 }];
    return c;
  })()],
  ["metadata_only_tool_claimed_direct", (() => {
    const c = clone();
    const cur = c.tools.find((t) => t.id === "cursor");
    cur.telemetryLevel = "direct";
    cur.dailySessions = [{ date: valid.windowEnd, sessions: 14 }];
    return c;
  })()],
  ["zero_tool_calls_with_spectrum_counts", (() => {
    const c = clone();
    c.tools[0].observed.toolCalls = 0;
    return c;
  })()],
  // 6 Codex R3 cross-field invariants
  ["spectrum_exceeds_tool_calls", (() => {
    const c = clone();
    c.tools[0].observed.toolCalls = 1;
    return c;
  })()],
  ["tier_count_with_unit_none", (() => {
    const c = clone();
    c.tools[0].modelTiers.unit = "none";
    return c;
  })()],
  ["direct_tool_reason_not_installed", (() => {
    const c = clone();
    c.tools[0].reasonCode = "not_installed";
    return c;
  })()],
  ["claude_mode_composer_unsupported", (() => {
    const c = clone();
    c.tools[0].modes = ["composer"];
    return c;
  })()],
  ["generated_at_predates_window_end", (() => {
    const c = clone();
    c.generatedAt = "2026-07-01T00:00:00.000Z";
    return c;
  })()],
  ["all_window_367_inclusive_days", (() => {
    const c = clone();
    c.window = "all";
    c.windowStart = "2025-12-29";
    c.windowEnd = "2026-12-30";
    return c;
  })()],
];

const demoPayload = buildSyntheticDemoPayload();
const outPath = path.join(root, "test", "golden-vectors.json");
fs.writeFileSync(
  outPath,
  JSON.stringify(
    {
      demoSubmission: valid,
      demoPayload,
      demoCanonicalBytes: serializeCanonicalPayload(demoPayload),
      maskedWithoutCursor: reduceSubmissionV2(valid, { excludeTools: ["cursor"] }),
      maskedWithoutClaude: reduceSubmissionV2(valid, { excludeTools: ["claude-code"] }),
      invalidSubmissions: invalidSubmissions.map(([name, data]) => ({ name, data })),
    },
    null,
    2
  ),
  "utf8"
);
console.log(`Generated ${outPath} (${invalidSubmissions.length} invalid variants)`);
