import type { PayloadV1 } from "./schema.js";
import { getArchetypeLabel } from "./render/i18n.js";

export function formatTerminalSummary(payload: PayloadV1, elapsedMs: number): string {
  const lines: string[] = [];
  const payloadKb = (Buffer.byteLength(JSON.stringify(payload), "utf8") / 1024).toFixed(1);
  const archetype = getArchetypeLabel(payload.archetype, "en");

  lines.push("");
  lines.push(`aifolio v${payload.cliVersion}  ·  ${payload.window} window  ·  ${(elapsedMs / 1000).toFixed(2)}s`);
  lines.push("─".repeat(62));

  for (const tool of payload.tools) {
    const mark = tool.detected ? "✓" : "–";
    const namePad = tool.name.padEnd(16);
    if (tool.sessions > 0) {
      const modes = tool.modes.length ? ` · ${tool.modes.join(", ")}` : "";
      lines.push(`  ${mark} ${namePad} ${String(tool.sessions).padStart(4)} sessions (${String(tool.share).padStart(2)}%)${modes}`);
    } else if (tool.detected) {
      lines.push(`  ${mark} ${namePad} config detected (0 sessions in window)`);
    } else {
      lines.push(`  ${mark} ${namePad} not found`);
    }
  }

  lines.push("─".repeat(62));
  lines.push(`  Archetype: ${archetype}   ·   Overall: ${payload.overallScore} / 100`);
  lines.push(
    `  Harness ${payload.axes.harness.score}  |  Agentic ${payload.axes.agentic.score}  |  Efficiency ${payload.axes.efficiency.score}  |  Spectrum ${payload.axes.spectrum.score}  |  Mastery ${payload.axes.consistency.score}`
  );
  lines.push(
    `  Evidence: ${payload.harness.instructionFiles} instructions · ${payload.harness.customSkills} skills · ${payload.harness.mcpCount} MCP (${payload.harness.mcpCategories.join(",") || "none"}) · ${payload.harness.hooks} hooks`
  );
  lines.push(
    `  Privacy:  0 prompts · 0 code snippets · 0 repo names · ${payloadKb} KB anonymized JSON`
  );
  lines.push("");

  return lines.join("\n");
}
