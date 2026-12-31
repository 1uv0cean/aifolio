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
  <g transform="translate(8 5) scale(0.5625)">
    <rect x="1" y="1" width="30" height="30" rx="8" fill="#13161d" stroke="#283040" stroke-width="1.5"/>
    <path d="M16 7.5L8.2 22.8H11.6L16 14.1L20.4 22.8H23.8L16 7.5Z" fill="#6ee7b7"/>
    <path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="#13161d" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <text x="30" y="18" fill="#eceef2" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11.5" font-weight="700">aifolio</text>
  <text x="${leftW + 10}" y="18" fill="#6ee7b7" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" font-weight="700">${escapeXml(scoreText)}</text>
  <text x="${leftW + scoreW + 4}" y="18" fill="#a8b1c4" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10.5">${escapeXml(rightText)}</text>
</svg>`;
}
