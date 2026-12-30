import { z } from "zod";

export const CLI_VERSION = "0.1.0";
export const SCHEMA_VERSION = 2 as const;
export const METHODOLOGY_VERSION = "2.1.0" as const;

export const MIN_DIRECT_SESSIONS_FOR_SCORE = 30;
export const MIN_DIRECT_DAYS_FOR_SCORE = 7;
export const MIN_AXIS_SAMPLES = 30;
export const MIN_VERIFY_OUTCOME_COVERAGE = 0.8;
export const MIN_SPECTRUM_CLASSIFIED_COVERAGE = 0.8;
export const MAX_PAYLOAD_BYTES = 65_536;
export const MAX_DAILY_ENTRIES = 366;

export function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidIsoTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  if (!isValidCalendarDate(value.slice(0, 10))) return false;
  return !Number.isNaN(Date.parse(value));
}

export const CalendarDateSchema = z
  .string()
  .refine(isValidCalendarDate, { message: "Invalid calendar date (YYYY-MM-DD)" });

export const IsoTimestampSchema = z
  .string()
  .refine(isValidIsoTimestamp, { message: "Invalid UTC ISO timestamp" });

export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  .max(32);

export const DigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/);

export const ToolIdSchema = z.enum([
  "claude-code",
  "codex",
  "cursor",
  "gemini-cli",
  "antigravity",
  "opencode",
  "copilot",
  "windsurf",
]);
export type ToolId = z.infer<typeof ToolIdSchema>;

export const TOOL_CATALOG: Record<
  ToolId,
  { name: string; kind: "CLI" | "IDE" | "IDE/CLI"; directCapable: boolean; allowedModes: readonly ToolMode[] }
> = {
  "claude-code": { name: "Claude Code", kind: "CLI", directCapable: true, allowedModes: ["agentic", "plan", "mcp", "subagent"] },
  codex: { name: "Codex CLI", kind: "CLI", directCapable: true, allowedModes: ["agentic", "plan", "mcp", "subagent", "patch", "multi_agent", "chat"] },
  cursor: { name: "Cursor", kind: "IDE", directCapable: false, allowedModes: ["agentic", "composer", "rules", "chat", "mcp"] },
  "gemini-cli": { name: "Gemini CLI", kind: "CLI", directCapable: true, allowedModes: ["search_cli", "tool_use", "mcp", "chat"] },
  antigravity: { name: "Antigravity", kind: "IDE", directCapable: true, allowedModes: ["agentic", "plan", "subagent", "workflows", "tool_use", "mcp"] },
  opencode: { name: "OpenCode", kind: "CLI", directCapable: false, allowedModes: ["agentic", "chat", "tool_use", "mcp"] },
  copilot: { name: "GitHub Copilot", kind: "IDE/CLI", directCapable: false, allowedModes: ["agentic", "chat", "rules", "mcp"] },
  windsurf: { name: "Windsurf", kind: "IDE", directCapable: false, allowedModes: ["cascade", "agentic", "rules", "mcp"] },
};

export const ALL_TOOL_IDS: readonly ToolId[] = [
  "claude-code",
  "codex",
  "cursor",
  "gemini-cli",
  "antigravity",
  "opencode",
  "copilot",
  "windsurf",
];

export const AxisIdSchema = z.enum([
  "harness",
  "agentic",
  "efficiency",
  "spectrum",
  "consistency",
]);
export type AxisId = z.infer<typeof AxisIdSchema>;

export const TelemetryLevelSchema = z.enum([
  "direct",
  "metadata_only",
  "config_only",
  "absent",
]);
export type TelemetryLevel = z.infer<typeof TelemetryLevelSchema>;

export const ToolReasonCodeSchema = z.enum([
  "ok",
  "not_installed",
  "no_activity_in_window",
  "metadata_only_sqlite",
  "archives_unparsed",
  "locked_or_unreadable",
  "unsupported_runtime",
  "partial_scan",
]);
export type ToolReasonCode = z.infer<typeof ToolReasonCodeSchema>;

export const ToolModeSchema = z.enum([
  "agentic",
  "plan",
  "mcp",
  "subagent",
  "patch",
  "multi_agent",
  "composer",
  "rules",
  "chat",
  "search_cli",
  "workflows",
  "tool_use",
  "cascade",
]);
export type ToolMode = z.infer<typeof ToolModeSchema>;

export const InstructionTypeSchema = z.enum([
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  ".cursorrules",
  ".cursor/rules",
  ".windsurfrules",
  ".windsurf/rules",
  "copilot-instructions.md",
  ".github/instructions",
]);
export type InstructionType = z.infer<typeof InstructionTypeSchema>;

export const McpCategorySchema = z.enum([
  "git",
  "database",
  "browser",
  "docs",
  "cloud",
  "comms",
  "design",
  "other",
]);
export type McpCategory = z.infer<typeof McpCategorySchema>;

export const TokenVolumeBucketSchema = z.enum([
  "<100K",
  "100K-1M",
  "1M-10M",
  "10M-100M",
  "100M-1B",
  "1B+",
]);
export type TokenVolumeBucket = z.infer<typeof TokenVolumeBucketSchema>;

export const ProvenanceSchema = z.enum([
  "self_reported_local_scan",
  "synthetic_demo",
]);
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const ArchetypeIdSchema = z.enum([
  "harness_architect",
  "agentic_orchestrator",
  "efficiency_engineer",
  "fullstack_builder",
  "multi_tool_polyglot",
  "insufficient_evidence",
]);
export type ArchetypeId = z.infer<typeof ArchetypeIdSchema>;

export const ModelTierUnitSchema = z.enum(["turn", "session", "none"]);
export type ModelTierUnit = z.infer<typeof ModelTierUnitSchema>;

export const WindowOptionSchema = z.enum(["90d", "180d", "365d", "all"]);
export type WindowOption = z.infer<typeof WindowOptionSchema>;

export const LangOptionSchema = z.enum(["en", "ko"]);
export type LangOption = z.infer<typeof LangOptionSchema>;

export const ModelTiersSchema = z.strictObject({
  frontier: z.number().int().min(0).max(1_000_000),
  balanced: z.number().int().min(0).max(1_000_000),
  fast: z.number().int().min(0).max(1_000_000),
  unknown: z.number().int().min(0).max(1_000_000),
  unit: ModelTierUnitSchema,
});
export type ModelTiers = z.infer<typeof ModelTiersSchema>;

export const SpectrumCountsSchema = z.strictObject({
  feature: z.number().int().min(0).max(10_000_000),
  debug: z.number().int().min(0).max(10_000_000),
  testVerify: z.number().int().min(0).max(10_000_000),
  refactor: z.number().int().min(0).max(10_000_000),
  designReview: z.number().int().min(0).max(10_000_000),
  unclassified: z.number().int().min(0).max(10_000_000),
});
export type SpectrumCounts = z.infer<typeof SpectrumCountsSchema>;

export const SpectrumSchema = z.strictObject({
  feature: z.number().int().min(0).max(100),
  debug: z.number().int().min(0).max(100),
  testVerify: z.number().int().min(0).max(100),
  refactor: z.number().int().min(0).max(100),
  designReview: z.number().int().min(0).max(100),
});
export type Spectrum = z.infer<typeof SpectrumSchema>;

export const HarnessSchema = z.strictObject({
  instructionFiles: z.number().int().min(0).max(1_000),
  instructionTypes: z.array(InstructionTypeSchema).max(9),
  customSkills: z.number().int().min(0).max(1_000),
  mcpCategories: z.array(McpCategorySchema).max(8),
  mcpRegistrations: z.number().int().min(0).max(500),
  hooks: z.number().int().min(0).max(500),
  plugins: z.number().int().min(0).max(500),
});
export type Harness = z.infer<typeof HarnessSchema>;

export const ToolCoverageSchema = z.strictObject({
  truncated: z.boolean(),
  skippedUnreadable: z.number().int().min(0).max(1_000_000),
  skippedSymlinks: z.number().int().min(0).max(1_000_000),
  skippedOversizedLines: z.number().int().min(0).max(10_000_000),
  skippedArchives: z.number().int().min(0).max(100_000),
  undatedRecords: z.number().int().min(0).max(10_000_000),
});
export type ToolCoverage = z.infer<typeof ToolCoverageSchema>;

export const ToolObservedSchema = z
  .strictObject({
    available: z.boolean(),
    tasks: z.number().int().min(0).max(500_000),
    toolCalls: z.number().int().min(0).max(10_000_000),
    planModeTasks: z.number().int().min(0).max(500_000),
    subagentParentTasks: z.number().int().min(0).max(500_000),
    childSubagentRuns: z.number().int().min(0).max(500_000),
    editTasks: z.number().int().min(0).max(500_000),
    verifyAttemptedAfterLastEditTasks: z.number().int().min(0).max(500_000),
    verifyPassedAfterLastEditTasks: z.number().int().min(0).max(500_000),
    verifyUnknownOutcomeTasks: z.number().int().min(0).max(500_000),
    tokenTurns: z.number().int().min(0).max(5_000_000),
    cacheReadRatio: z.number().min(0).max(1).finite().nullable(),
    tokenVolumeBucket: TokenVolumeBucketSchema.nullable(),
    spectrumCounts: SpectrumCountsSchema,
  })
  .superRefine((obs, ctx) => {
    const spTotal =
      obs.spectrumCounts.feature +
      obs.spectrumCounts.debug +
      obs.spectrumCounts.testVerify +
      obs.spectrumCounts.refactor +
      obs.spectrumCounts.designReview +
      obs.spectrumCounts.unclassified;

    if (!obs.available) {
      if (
        obs.tasks !== 0 ||
        obs.toolCalls !== 0 ||
        obs.planModeTasks !== 0 ||
        obs.subagentParentTasks !== 0 ||
        obs.childSubagentRuns !== 0 ||
        obs.editTasks !== 0 ||
        obs.verifyAttemptedAfterLastEditTasks !== 0 ||
        obs.verifyPassedAfterLastEditTasks !== 0 ||
        obs.verifyUnknownOutcomeTasks !== 0 ||
        obs.tokenTurns !== 0 ||
        obs.cacheReadRatio !== null ||
        obs.tokenVolumeBucket !== null ||
        spTotal !== 0
      ) {
        ctx.addIssue({ code: "custom", message: "observed.available=false requires zeroed counts" });
      }
    }
    if (obs.toolCalls === 0 && spTotal > 0) {
      ctx.addIssue({ code: "custom", message: "spectrumCounts requires toolCalls > 0" });
    }
    if (spTotal > obs.toolCalls) {
      ctx.addIssue({ code: "custom", message: "spectrumCounts total cannot exceed toolCalls" });
    }
    if (obs.planModeTasks > obs.tasks) {
      ctx.addIssue({ code: "custom", message: "planModeTasks exceeds tasks" });
    }
    if (obs.subagentParentTasks > obs.tasks) {
      ctx.addIssue({ code: "custom", message: "subagentParentTasks exceeds tasks" });
    }
    if (obs.editTasks > obs.tasks) {
      ctx.addIssue({ code: "custom", message: "editTasks exceeds tasks" });
    }
    if (obs.verifyAttemptedAfterLastEditTasks > obs.editTasks) {
      ctx.addIssue({ code: "custom", message: "verifyAttempted exceeds editTasks" });
    }
    if (obs.verifyPassedAfterLastEditTasks > obs.verifyAttemptedAfterLastEditTasks) {
      ctx.addIssue({ code: "custom", message: "verifyPassed exceeds verifyAttempted" });
    }
    if (obs.verifyUnknownOutcomeTasks > obs.verifyAttemptedAfterLastEditTasks) {
      ctx.addIssue({ code: "custom", message: "verifyUnknown exceeds verifyAttempted" });
    }
    if (
      obs.verifyPassedAfterLastEditTasks + obs.verifyUnknownOutcomeTasks >
      obs.verifyAttemptedAfterLastEditTasks
    ) {
      ctx.addIssue({ code: "custom", message: "verify outcomes exceed verifyAttempted" });
    }
    if (obs.tokenTurns === 0 && (obs.cacheReadRatio !== null || obs.tokenVolumeBucket !== null)) {
      ctx.addIssue({ code: "custom", message: "token metrics require tokenTurns > 0" });
    }
  });
export type ToolObserved = z.infer<typeof ToolObservedSchema>;

export const DailySessionEntrySchema = z.strictObject({
  date: CalendarDateSchema,
  sessions: z.number().int().min(1).max(10_000),
});
export type DailySessionEntry = z.infer<typeof DailySessionEntrySchema>;

export const ToolSubmissionSchema = z
  .strictObject({
    id: ToolIdSchema,
    telemetryLevel: TelemetryLevelSchema,
    detected: z.boolean(),
    reasonCode: ToolReasonCodeSchema,
    sessions: z.number().int().min(0).max(500_000),
    dailySessions: z.array(DailySessionEntrySchema).max(MAX_DAILY_ENTRIES),
    modes: z.array(ToolModeSchema).max(13),
    modelTiers: ModelTiersSchema,
    observed: ToolObservedSchema,
    harness: HarnessSchema,
    coverage: ToolCoverageSchema,
  })
  .superRefine((tool, ctx) => {
    const cap = TOOL_CATALOG[tool.id];
    let prev = "";
    let dailySum = 0;
    for (const d of tool.dailySessions) {
      if (d.date <= prev) {
        ctx.addIssue({ code: "custom", message: "dailySessions must be strictly sorted unique dates" });
        break;
      }
      prev = d.date;
      dailySum += d.sessions;
    }

    if (tool.telemetryLevel === "direct") {
      if (!cap.directCapable) {
        ctx.addIssue({ code: "custom", message: `${tool.id} does not support direct telemetry` });
      }
      if (!tool.detected) {
        ctx.addIssue({ code: "custom", message: "direct tool must have detected=true" });
      }
      if (tool.reasonCode !== "ok" && tool.reasonCode !== "partial_scan") {
        ctx.addIssue({ code: "custom", message: "direct tool reasonCode must be ok or partial_scan" });
      }
      if (tool.sessions <= 0 || dailySum !== tool.sessions) {
        ctx.addIssue({ code: "custom", message: "direct tool sessions must be >0 and equal sum(dailySessions)" });
      }
      if (tool.observed.tasks > tool.sessions) {
        ctx.addIssue({ code: "custom", message: "observed.tasks cannot exceed sessions" });
      }
      const mt = tool.modelTiers;
      const mtSum = mt.frontier + mt.balanced + mt.fast + mt.unknown;
      if ((mtSum === 0) !== (mt.unit === "none")) {
        ctx.addIssue({ code: "custom", message: "modelTiers unit='none' iff all tier counts are 0" });
      }
    } else {
      const mt = tool.modelTiers;
      if (mt.unit !== "none" || mt.frontier !== 0 || mt.balanced !== 0 || mt.fast !== 0 || mt.unknown !== 0) {
        ctx.addIssue({ code: "custom", message: "non-direct tool must have zeroed modelTiers with unit='none'" });
      }
      if (tool.observed.available) {
        ctx.addIssue({ code: "custom", message: "non-direct tool cannot set observed.available=true" });
      }
      if (tool.dailySessions.length > 0) {
        ctx.addIssue({ code: "custom", message: "non-direct tool cannot include dailySessions" });
      }
    }

    if (tool.telemetryLevel === "metadata_only" && !tool.detected) {
      ctx.addIssue({ code: "custom", message: "metadata_only tool must have detected=true" });
    }
    if (tool.telemetryLevel === "config_only") {
      if (!tool.detected || tool.sessions !== 0) {
        ctx.addIssue({ code: "custom", message: "config_only tool must have detected=true and sessions=0" });
      }
    }
    if (tool.telemetryLevel === "absent") {
      const h = tool.harness;
      if (
        tool.detected ||
        tool.sessions !== 0 ||
        tool.modes.length > 0 ||
        h.instructionFiles !== 0 ||
        h.instructionTypes.length > 0 ||
        h.customSkills !== 0 ||
        h.mcpCategories.length > 0 ||
        h.mcpRegistrations !== 0 ||
        h.hooks !== 0 ||
        h.plugins !== 0
      ) {
        ctx.addIssue({ code: "custom", message: "absent tool must have detected=false and zeroed fields" });
      }
    }
    if (!tool.detected && tool.telemetryLevel !== "absent") {
      ctx.addIssue({ code: "custom", message: "detected=false requires telemetryLevel='absent'" });
    }

    if (new Set(tool.modes).size !== tool.modes.length) {
      ctx.addIssue({ code: "custom", message: "modes must be unique" });
    }
    for (const m of tool.modes) {
      if (!cap.allowedModes.includes(m)) {
        ctx.addIssue({ code: "custom", message: `mode '${m}' is not supported for ${tool.id}` });
        break;
      }
    }
    if (new Set(tool.harness.instructionTypes).size !== tool.harness.instructionTypes.length) {
      ctx.addIssue({ code: "custom", message: "instructionTypes must be unique" });
    }
    if (new Set(tool.harness.mcpCategories).size !== tool.harness.mcpCategories.length) {
      ctx.addIssue({ code: "custom", message: "mcpCategories must be unique" });
    }
  });
export type ToolSubmission = z.infer<typeof ToolSubmissionSchema>;

export const ScanCoverageSchema = z.strictObject({
  truncated: z.boolean(),
  skippedUnreadable: z.number().int().min(0).max(1_000_000),
  skippedSymlinks: z.number().int().min(0).max(1_000_000),
  skippedOversizedLines: z.number().int().min(0).max(10_000_000),
  skippedArchives: z.number().int().min(0).max(100_000),
  undatedRecords: z.number().int().min(0).max(10_000_000),
  projectDirsScanned: z.number().int().min(0).max(100),
  projectDirsCapped: z.boolean(),
});
export type ScanCoverage = z.infer<typeof ScanCoverageSchema>;

export const WorkspaceScopeSchema = z.strictObject({
  projectDirsScanned: z.number().int().min(0).max(100),
  projectDirsCapped: z.boolean(),
});
export type WorkspaceScope = z.infer<typeof WorkspaceScopeSchema>;

export const GitCrossCheckSchema = z.strictObject({
  enabled: z.literal(true),
  scope: z.literal("current_repo_all_authors"),
  commitCount: z.number().int().min(0).max(1_000_000),
  activeCommitDays: z.number().int().min(0).max(10_000),
  testFileChangeRatio: z.number().min(0).max(1).finite(),
  truncated: z.boolean(),
});
export type GitCrossCheck = z.infer<typeof GitCrossCheckSchema>;

export const PrivacyFlagsSchema = z.strictObject({
  promptsIncluded: z.literal(false),
  sourceCodeIncluded: z.literal(false),
  repoNamesIncluded: z.literal(false),
  costAndTokensHidden: z.boolean(),
  mcpNamesAnonymized: z.literal(true),
});
export type PrivacyFlags = z.infer<typeof PrivacyFlagsSchema>;

export const SubmissionV2Schema = z
  .strictObject({
    schemaVersion: z.literal(2),
    methodologyVersion: z.literal(METHODOLOGY_VERSION),
    cliVersion: SemverSchema,
    provenance: ProvenanceSchema,
    window: WindowOptionSchema,
    windowStart: CalendarDateSchema,
    windowEnd: CalendarDateSchema,
    generatedAt: IsoTimestampSchema,
    privacy: PrivacyFlagsSchema,
    workspaceScope: WorkspaceScopeSchema,
    tools: z.array(ToolSubmissionSchema).min(1).max(8),
    gitCrossCheck: GitCrossCheckSchema.optional(),
  })
  .superRefine((sub, ctx) => {
    if (sub.windowStart > sub.windowEnd) {
      ctx.addIssue({ code: "custom", message: "windowStart must be <= windowEnd" });
      return;
    }
    if (sub.generatedAt.slice(0, 10) < sub.windowEnd) {
      ctx.addIssue({ code: "custom", message: "generatedAt cannot predate windowEnd" });
    }
    const spanDays = Math.round(
      (Date.parse(`${sub.windowEnd}T00:00:00Z`) - Date.parse(`${sub.windowStart}T00:00:00Z`)) / 86_400_000
    );
    const expectedSpan =
      sub.window === "90d" ? 89 : sub.window === "180d" ? 179 : sub.window === "365d" ? 364 : null;
    if (expectedSpan !== null && spanDays !== expectedSpan) {
      ctx.addIssue({
        code: "custom",
        message: `window ${sub.window} requires exact ${expectedSpan + 1}-day span`,
      });
    } else if (sub.window === "all" && spanDays + 1 > 366) {
      ctx.addIssue({ code: "custom", message: "all window span cannot exceed 366 inclusive days" });
    }

    const seen = new Set<string>();
    for (const t of sub.tools) {
      if (seen.has(t.id)) {
        ctx.addIssue({ code: "custom", message: `Duplicate tool id: ${t.id}` });
      }
      seen.add(t.id);
      for (const d of t.dailySessions) {
        if (d.date < sub.windowStart || d.date > sub.windowEnd) {
          ctx.addIssue({ code: "custom", message: "dailySessions date outside [windowStart, windowEnd]" });
          break;
        }
      }
      if (sub.privacy.costAndTokensHidden && t.observed.tokenVolumeBucket !== null) {
        ctx.addIssue({ code: "custom", message: "tokenVolumeBucket must be null when costAndTokensHidden=true" });
      }
    }
  });
export type SubmissionV2 = z.infer<typeof SubmissionV2Schema>;

// Closed per-axis evidence schemas
export const HarnessEvidenceSchema = z.strictObject({
  instructionFiles: z.number().int().min(0),
  customSkills: z.number().int().min(0),
  mcpCategories: z.array(McpCategorySchema).max(8),
  mcpRegistrations: z.number().int().min(0),
  hooks: z.number().int().min(0),
  plugins: z.number().int().min(0),
});

export const AgenticEvidenceSchema = z.strictObject({
  observedTasks: z.number().int().min(0),
  avgStepsPerTask: z.number().min(0).finite().nullable(),
  planModePct: z.number().int().min(0).max(100).nullable(),
  subagentParentPct: z.number().int().min(0).max(100).nullable(),
  childSubagentRuns: z.number().int().min(0),
  verifyAttemptedPct: z.number().int().min(0).max(100).nullable(),
  verifyPassedPct: z.number().int().min(0).max(100).nullable(),
  verifyOutcomeCoveragePct: z.number().int().min(0).max(100).nullable(),
});

export const EfficiencyEvidenceSchema = z.strictObject({
  cacheHitPct: z.number().int().min(0).max(100).nullable(),
  cacheHitMethod: z.literal("turn_weighted_tool_mean"),
  tokenTurns: z.number().int().min(0),
  tokenDataAvailable: z.boolean(),
  frontierSharePct: z.number().int().min(0).max(100).nullable(),
  balancedSharePct: z.number().int().min(0).max(100).nullable(),
  fastSharePct: z.number().int().min(0).max(100).nullable(),
  unknownTierCount: z.number().int().min(0),
});

export const SpectrumEvidenceSchema = z.strictObject({
  classifiedEvents: z.number().int().min(0),
  unclassifiedEvents: z.number().int().min(0),
  activeAreas: z.number().int().min(0).max(5),
  testVerifyPct: z.number().int().min(0).max(100).nullable(),
  debugRefactorPct: z.number().int().min(0).max(100).nullable(),
});

export const ConsistencyEvidenceSchema = z.strictObject({
  directTools: z.number().int().min(0).max(8),
  metadataOnlyTools: z.number().int().min(0).max(8),
  directActiveDays: z.number().int().min(0),
  longestStreak: z.number().int().min(0),
  trendComparable: z.boolean(),
  trendDeltaPct: z.number().int().min(-100).max(100).nullable(),
});

export const ActivityBucketSchema = z.strictObject({
  date: CalendarDateSchema,
  observed: z.boolean(),
  level: z.number().int().min(0).max(4),
  sessions: z.number().int().min(0).max(100_000),
});
export type ActivityBucket = z.infer<typeof ActivityBucketSchema>;

export const ToolSummarySchema = z.strictObject({
  id: ToolIdSchema,
  name: z.string().max(40),
  kind: z.enum(["CLI", "IDE", "IDE/CLI"]),
  telemetryLevel: TelemetryLevelSchema,
  detected: z.boolean(),
  reasonCode: ToolReasonCodeSchema,
  sessions: z.number().int().min(0).max(500_000),
  share: z.number().int().min(0).max(100),
  activeDays: z.number().int().min(0).max(MAX_DAILY_ENTRIES),
  modes: z.array(ToolModeSchema).max(13),
  modelTiers: ModelTiersSchema,
  skippedArchives: z.number().int().min(0).max(100_000).optional(),
});
export type ToolSummary = z.infer<typeof ToolSummarySchema>;

export const EligibilitySchema = z.strictObject({
  compositeEligible: z.boolean(),
  minDirectSessions: z.number().int().min(1),
  minDirectActiveDays: z.number().int().min(1),
  directSessions: z.number().int().min(0),
  directActiveDays: z.number().int().min(0),
  availableAxesCount: z.number().int().min(0).max(5),
  excludedMetadataTools: z.array(ToolIdSchema).max(8),
  insufficientReason: z.enum([
    "none",
    "insufficient_direct_sessions",
    "insufficient_active_days",
    "incomplete_direct_coverage",
    "missing_required_axis",
  ]),
});
export type Eligibility = z.infer<typeof EligibilitySchema>;

export const EfficiencySchema = z.strictObject({
  cacheHitRatio: z.number().min(0).max(1).finite().nullable(),
  cacheHitMethod: z.literal("turn_weighted_tool_mean"),
  verifyAttemptedRatio: z.number().min(0).max(1).finite().nullable(),
  verifyPassedRatio: z.number().min(0).max(1).finite().nullable(),
  avgStepsPerTask: z.number().min(0).finite().nullable(),
  tokenDataAvailable: z.boolean(),
  totalTokensBucket: TokenVolumeBucketSchema.nullable(),
  totalTokensBucketKind: z.literal("largest_tool_bucket"),
});
export type Efficiency = z.infer<typeof EfficiencySchema>;

export const PayloadV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  methodologyVersion: z.literal(METHODOLOGY_VERSION),
  cliVersion: SemverSchema,
  provenance: ProvenanceSchema,
  window: WindowOptionSchema,
  windowStart: CalendarDateSchema,
  windowEnd: CalendarDateSchema,
  generatedAt: IsoTimestampSchema,
  privacy: PrivacyFlagsSchema,
  scanCoverage: ScanCoverageSchema,
  eligibility: EligibilitySchema,
  archetype: ArchetypeIdSchema,
  overallScore: z.number().int().min(0).max(100).nullable(),
  totalSessions: z.number().int().min(0).max(4_000_000),
  directSessions: z.number().int().min(0).max(4_000_000),
  metadataSessions: z.number().int().min(0).max(4_000_000),
  detectedToolCount: z.number().int().min(0).max(8),
  totalAdapters: z.literal(8),
  axes: z.strictObject({
    harness: z.strictObject({
      score: z.number().int().min(0).max(100).nullable(),
      available: z.boolean(),
      evidence: HarnessEvidenceSchema,
    }),
    agentic: z.strictObject({
      score: z.number().int().min(0).max(100).nullable(),
      available: z.boolean(),
      evidence: AgenticEvidenceSchema,
    }),
    efficiency: z.strictObject({
      score: z.number().int().min(0).max(100).nullable(),
      available: z.boolean(),
      evidence: EfficiencyEvidenceSchema,
    }),
    spectrum: z.strictObject({
      score: z.number().int().min(0).max(100).nullable(),
      available: z.boolean(),
      evidence: SpectrumEvidenceSchema,
    }),
    consistency: z.strictObject({
      score: z.number().int().min(0).max(100).nullable(),
      available: z.boolean(),
      evidence: ConsistencyEvidenceSchema,
    }),
  }),
  tools: z.array(ToolSummarySchema).min(0).max(8),
  spectrum: SpectrumSchema,
  efficiency: EfficiencySchema,
  harness: HarnessSchema,
  inventoryHarness: HarnessSchema,
  activity: z.strictObject({
    unit: z.literal("sessions_by_first_in_window_day"),
    gridDays: z.number().int().min(1).max(366),
    activeDays: z.number().int().min(0).max(366),
    streakDays: z.number().int().min(0).max(366),
    longestStreak: z.number().int().min(0).max(366),
    trendComparable: z.boolean(),
    trendDeltaPct: z.number().int().min(-100).max(100).nullable(),
    buckets: z.array(ActivityBucketSchema).max(366),
  }),
  gitCrossCheck: GitCrossCheckSchema.optional(),
  contentDigest: DigestSchema,
});
export type PayloadV2 = z.infer<typeof PayloadV2Schema>;

export type PayloadV1 = PayloadV2;
export const PayloadV1Schema = PayloadV2Schema;
