import { z } from "zod";

export const CLI_VERSION = "0.1.0";
export const SCHEMA_VERSION = 1 as const;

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

export const AxisIdSchema = z.enum([
  "harness",
  "agentic",
  "efficiency",
  "spectrum",
  "consistency",
]);
export type AxisId = z.infer<typeof AxisIdSchema>;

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

export const ArchetypeIdSchema = z.enum([
  "harness_architect",
  "agentic_orchestrator",
  "efficiency_engineer",
  "fullstack_builder",
  "multi_tool_polyglot",
  "emerging_builder",
]);
export type ArchetypeId = z.infer<typeof ArchetypeIdSchema>;

export const WindowOptionSchema = z.enum(["90d", "180d", "365d", "all"]);
export type WindowOption = z.infer<typeof WindowOptionSchema>;

export const LangOptionSchema = z.enum(["en", "ko"]);
export type LangOption = z.infer<typeof LangOptionSchema>;

export const ModelTiersSchema = z
  .object({
    frontier: z.number().int().min(0),
    balanced: z.number().int().min(0),
    fast: z.number().int().min(0),
  })
  .strict();
export type ModelTiers = z.infer<typeof ModelTiersSchema>;

export const AxisMetricSchema = z
  .object({
    score: z.number().int().min(0).max(100),
    available: z.boolean(),
    evidence: z.record(
      z.string(),
      z.union([z.number(), z.boolean(), z.string(), z.array(z.string())])
    ),
  })
  .strict();
export type AxisMetric = z.infer<typeof AxisMetricSchema>;

export const ToolSummarySchema = z
  .object({
    id: ToolIdSchema,
    name: z.string(),
    kind: z.enum(["CLI", "IDE", "IDE/CLI"]),
    detected: z.boolean(),
    sessions: z.number().int().min(0),
    share: z.number().int().min(0).max(100),
    activeDays: z.number().int().min(0),
    modes: z.array(z.string()),
    modelTiers: ModelTiersSchema,
    note: z.string().optional(),
  })
  .strict();
export type ToolSummary = z.infer<typeof ToolSummarySchema>;

export const SpectrumSchema = z
  .object({
    feature: z.number().int().min(0).max(100),
    debug: z.number().int().min(0).max(100),
    testVerify: z.number().int().min(0).max(100),
    refactor: z.number().int().min(0).max(100),
    designReview: z.number().int().min(0).max(100),
  })
  .strict();
export type Spectrum = z.infer<typeof SpectrumSchema>;

export const EfficiencySchema = z
  .object({
    cacheHitRatio: z.number().min(0).max(1).nullable(),
    verifyLoopRatio: z.number().min(0).max(1).nullable(),
    avgStepsPerTask: z.number().min(0).nullable(),
    focusedSessionRatio: z.number().min(0).max(1).nullable(),
    tokenDataAvailable: z.boolean(),
    totalTokensBucket: z.string().optional(),
  })
  .strict();
export type Efficiency = z.infer<typeof EfficiencySchema>;

export const HarnessSchema = z
  .object({
    instructionFiles: z.number().int().min(0),
    instructionTypes: z.array(z.string()),
    customSkills: z.number().int().min(0),
    mcpCategories: z.array(McpCategorySchema),
    mcpCount: z.number().int().min(0),
    hooks: z.number().int().min(0),
    plugins: z.number().int().min(0),
  })
  .strict();
export type Harness = z.infer<typeof HarnessSchema>;

export const ActivityBucketSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    level: z.number().int().min(0).max(4),
    sessions: z.number().int().min(0),
  })
  .strict();
export type ActivityBucket = z.infer<typeof ActivityBucketSchema>;

export const GitCrossCheckSchema = z
  .object({
    enabled: z.boolean(),
    commitCount: z.number().int().min(0),
    activeCommitDays: z.number().int().min(0),
    testFileChangeRatio: z.number().min(0).max(1),
  })
  .strict();
export type GitCrossCheck = z.infer<typeof GitCrossCheckSchema>;

export const PayloadV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    cliVersion: z.string(),
    window: WindowOptionSchema,
    generatedAt: z.string(),
    integrityHash: z.string(),
    privacy: z
      .object({
        promptsIncluded: z.literal(false),
        sourceCodeIncluded: z.literal(false),
        repoNamesIncluded: z.literal(false),
        costAndTokensHidden: z.boolean(),
        mcpNamesAnonymized: z.literal(true),
      })
      .strict(),
    archetype: ArchetypeIdSchema,
    overallScore: z.number().int().min(0).max(100),
    totalSessions: z.number().int().min(0),
    detectedToolCount: z.number().int().min(0).max(8),
    totalAdapters: z.literal(8),
    axes: z
      .object({
        harness: AxisMetricSchema,
        agentic: AxisMetricSchema,
        efficiency: AxisMetricSchema,
        spectrum: AxisMetricSchema,
        consistency: AxisMetricSchema,
      })
      .strict(),
    tools: z.array(ToolSummarySchema),
    spectrum: SpectrumSchema,
    efficiency: EfficiencySchema,
    harness: HarnessSchema,
    activity: z
      .object({
        activeDays: z.number().int().min(0),
        streakDays: z.number().int().min(0),
        longestStreak: z.number().int().min(0),
        sixMonthDelta: z.number().int(),
        buckets: z.array(ActivityBucketSchema),
      })
      .strict(),
    gitCrossCheck: GitCrossCheckSchema.optional(),
  })
  .strict();

export type PayloadV1 = z.infer<typeof PayloadV1Schema>;
