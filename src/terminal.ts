import type { PayloadV2 } from "./schema.js";
import { getArchetypeLabel, getTelemetryLabel } from "./render/i18n.js";

export function formatTerminalSummary(payload: PayloadV2, elapsedMs: number): string {
  const lines: string[] = [];
  const payloadKb = (Buffer.byteLength(JSON.stringify(payload), "utf8") / 1024).toFixed(1);
  const archetype = getArchetypeLabel(payload.archetype, "en");
  const fmtScore = (n: number | null) => (n === null ? "N/A" : String(n));
  const provLabel =
    payload.provenance === "synthetic_demo"
      ? "Synthetic Demo"
      : "Self-reported local scan";

  lines.push("");
  lines.push(
    `aifolio v${payload.cliVersion}  ·  ${provLabel} (v${payload.methodologyVersion})  ·  ${payload.window}  ·  ${(elapsedMs / 1000).toFixed(2)}s`
  );
  lines.push("─".repeat(74));

  if (payload.tools.length === 0) {
    lines.push("  (all tools excluded — no visible entries)");
  } else {
    for (const tool of payload.tools) {
      const mark = tool.detected ? "✓" : "–";
      const namePad = tool.name.padEnd(16);
      const level = getTelemetryLabel(tool.telemetryLevel, "en");
      if (tool.telemetryLevel === "direct" && tool.sessions > 0) {
        const modes = tool.modes.length ? ` · ${tool.modes.join(", ")}` : "";
        lines.push(
          `  ${mark} ${namePad} ${String(tool.sessions).padStart(4)} sessions (${String(tool.share).padStart(3)}%) [${level}]${modes}`
        );
      } else if (tool.telemetryLevel === "metadata_only") {
        lines.push(`  ${mark} ${namePad} ${String(tool.sessions).padStart(4)} inventory items [${level}]`);
      } else if (tool.detected) {
        lines.push(`  ${mark} ${namePad} config/inventory only [${tool.reasonCode}]`);
      } else {
        lines.push(`  ${mark} ${namePad} not found`);
      }
    }
  }

  lines.push("─".repeat(74));
  const overallDisplay =
    payload.overallScore !== null
      ? `${payload.overallScore} / 100`
      : `N/A (${payload.eligibility.insufficientReason})`;
  lines.push(`  Profile: ${archetype}   ·   Composite: ${overallDisplay}`);
  lines.push(
    `  Harness ${fmtScore(payload.axes.harness.score)}  |  Agentic ${fmtScore(payload.axes.agentic.score)}  |  Efficiency ${fmtScore(payload.axes.efficiency.score)}  |  Spectrum ${fmtScore(payload.axes.spectrum.score)}  |  Consistency ${fmtScore(payload.axes.consistency.score)}`
  );
  lines.push(
    `  Coverage: ${payload.directSessions} direct sessions / ${payload.eligibility.directActiveDays} days · ${payload.metadataSessions} metadata items · ${payload.scanCoverage.skippedArchives} archives unparsed · ${payload.scanCoverage.skippedOversizedLines} oversized lines`
  );
  lines.push(
    `  Harness:  ${payload.harness.instructionFiles} instructions · ${payload.harness.customSkills} skills · ${payload.harness.mcpRegistrations} MCP regs (${payload.harness.mcpCategories.join(",") || "none"}) · ${payload.harness.hooks} hooks`
  );
  lines.push(
    `  Privacy:  0 prompts · 0 code snippets · 0 repo names · ${payloadKb} KB anonymized summary`
  );
  lines.push("");

  return lines.join("\n");
}
