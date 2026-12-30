import type { PayloadV2 } from "../schema.js";
import { getArchetypeLabel } from "./i18n.js";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderBadgeSvg(payload: PayloadV2): string {
  const archetype = getArchetypeLabel(payload.archetype, "en");
  const scoreText = payload.overallScore !== null ? `${payload.overallScore}/100` : "N/A";
  const prov = payload.provenance === "synthetic_demo" ? "demo" : "self-reported";
  const rightText = `· ${archetype} · ${prov} · ${payload.detectedToolCount}/8`;
  const leftW = 86;
  const scoreW = payload.overallScore !== null ? 54 : 38;
  const rightW = Math.max(168, Math.ceil(rightText.length * 6.5) + 18);
  const totalW = leftW + scoreW + rightW;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="28" viewBox="0 0 ${totalW} 28" role="img" aria-label="aifolio ${escapeXml(scoreText)} ${escapeXml(archetype)} (${escapeXml(prov)})">
  <rect x="0.5" y="0.5" width="${totalW - 1}" height="27" rx="6" fill="#13161c" stroke="#313847"/>
  <rect x="1" y="1" width="${leftW}" height="26" rx="5" fill="#1b202b"/>
  <rect x="12" y="9" width="10" height="10" rx="2.5" fill="#6ee7b7"/>
  <text x="27" y="18" fill="#eceef2" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11.5" font-weight="700">aifolio</text>
  <text x="${leftW + 10}" y="18" fill="#6ee7b7" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" font-weight="700">${escapeXml(scoreText)}</text>
  <text x="${leftW + scoreW + 4}" y="18" fill="#a8b1c4" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10.5">${escapeXml(rightText)}</text>
</svg>`;
}
