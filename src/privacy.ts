import { createHash } from "node:crypto";
import type { McpCategory, TokenVolumeBucket } from "./schema.js";

const NORMALIZED_FORBIDDEN_KEYS = new Set([
  "prompt",
  "prompts",
  "usermessage",
  "assistantresponse",
  "rawprompt",
  "rawtext",
  "sourcecode",
  "codesnippet",
  "diff",
  "cwd",
  "repository",
  "reponame",
  "filepath",
  "fullpath",
  "email",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "secret",
  "clientsecret",
  "password",
  "command",
  "stdout",
  "stderr",
  "authorization",
  "cookie",
  "token",
  "note",
  "thinking",
  "args",
  "arguments",
  "toolinput",
  "tooloutput",
]);

// Violation checks return fixed rule codes only — never echoing matched values.
// windows_path_slash excludes URL schemes such as https:// and http://.
const FORBIDDEN_VALUE_PATTERNS: Array<{ code: string; regex: RegExp }> = [
  { code: "windows_path", regex: /(?:^|[\s"'=(])[A-Za-z]:\\[A-Za-z0-9._\-\s\\]{2,}/ },
  {
    code: "windows_path_slash",
    regex: /(?:^|[\s"'=(])(?![A-Za-z][A-Za-z0-9+.-]*:\/\/)[A-Za-z]:\/[A-Za-z0-9._\-\s/]{2,}/,
  },
  { code: "unc_path", regex: /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._\-\\]+/ },
  {
    code: "posix_abs_path",
    regex: /(?:^|[\s"'=(])\/(?:Users|home|var|private|opt|etc|mnt|srv|tmp|root|proc)\/[^\s"')]+/,
  },
  { code: "email_address", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { code: "anthropic_key", regex: /\bsk-ant-[A-Za-z0-9_-]{8,}/ },
  { code: "openai_key", regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/ },
  { code: "google_api_key", regex: /\bAIza[0-9A-Za-z_-]{20,}/ },
  { code: "github_token", regex: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/ },
  { code: "aws_access_key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { code: "slack_token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { code: "npm_token", regex: /\bnpm_[A-Za-z0-9]{20,}/ },
  { code: "aifolio_token", regex: /\baf(?:s)?_[A-Za-z0-9_-]{16,}/ },
  { code: "jwt_token", regex: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/ },
  {
    code: "dotted_secret",
    regex: /\b(?=[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b)(?=.*\d)[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/,
  },
  { code: "bearer_header", regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i },
  { code: "private_key_block", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { code: "url_userinfo", regex: /https?:\/\/[^\s"'<>/@]+:[^\s"'<>/@]+@/i },
  { code: "url_with_query", regex: /https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/i },
  {
    code: "private_url",
    regex: /https?:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|localhost\b|127\.0\.0\.1\b|\[::1\]|[^/\s]+\.(?:internal|local|corp|lan|intranet)\b|[^/\s]+\/internal\/)/i,
  },
];

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, "");
}

export function categorizeMcpServer(rawName: string): McpCategory {
  const n = rawName.toLowerCase();
  if (/figma|sketch|canva|storybook|design|excalidraw/.test(n)) return "design";
  if (/github|gitlab|bitbucket|(?:^|[^a-z0-9])git(?:$|[^a-z0-9])/.test(n)) return "git";
  if (
    /postgres|mysql|sqlite|mongo|supabase|neon|redis|prisma|sql|oracle|mssql|database|(?:^|[^a-z0-9])(?:pg|db)(?:$|[^a-z0-9])/.test(
      n
    )
  ) {
    return "database";
  }
  if (
    /playwright|puppeteer|browser|chrome|chromium|selenium|fetch|firecrawl|scrape|(?:^|[^a-z0-9])web(?:$|[^a-z0-9])|search/.test(
      n
    )
  ) {
    return "browser";
  }
  if (/notion|confluence|context7|docs|linear|jira|obsidian|wiki|markdown|gdrive|drive/.test(n)) {
    return "docs";
  }
  if (/aws|gcp|azure|vercel|cloudflare|docker|k8s|kube|sentry|terraform|datadog|netlify|fly/.test(n)) {
    return "cloud";
  }
  if (/slack|discord|gmail|mail|email|calendar|teams|telegram|twilio/.test(n)) {
    return "comms";
  }
  return "other";
}

export type ShellCategory = "test" | "build" | "lint" | "git" | "debug" | "refactor" | "unclassified";

function extractPrimaryCommands(rawCommand: string): string[] {
  const trimmed = rawCommand.trim();
  if (!trimmed) return [];
  const segments = trimmed.split(/(?:&&|\|\||;|\r?\n|\|)/);
  const out: string[] = [];
  for (const seg of segments.slice(0, 6)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
    if (tokens[idx] === "env") idx++;
    if (tokens[idx] === "npx" || tokens[idx] === "pnpx" || tokens[idx] === "bunx") idx++;
    if (idx >= tokens.length) continue;
    const head = tokens[idx].replace(/^["']|["']$/g, "").replace(/\.cmd$|\.exe$|\.ps1$/i, "").toLowerCase();
    const base = head.split(/[/\\]/).pop() || head;
    const rest = tokens.slice(idx + 1, idx + 4).map((t) => t.toLowerCase()).join(" ");
    out.push(`${base} ${rest}`.trim());
  }
  return out;
}

export function classifyShellCommand(rawCommand: string): ShellCategory {
  const parts = extractPrimaryCommands(rawCommand);
  let best: ShellCategory = "unclassified";
  for (const part of parts) {
    if (
      /^(?:vitest|jest|pytest|mocha|ava|playwright|cypress)\b/.test(part) ||
      /^(?:cargo|go|dotnet)\s+test\b/.test(part) ||
      /^(?:gradle|gradlew|mvn|mvnw)\s+(?:test|check|verify)\b/.test(part) ||
      /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[a-z0-9_-]+)?\b/.test(part) ||
      /^node\s+--test\b/.test(part)
    ) {
      return "test";
    }
    if (
      /^(?:tsc|typecheck|esbuild|tsup|webpack|rollup|vite\s+build|next\s+build)\b/.test(part) ||
      /^(?:cargo|go|dotnet)\s+build\b/.test(part) ||
      /^(?:gradle|gradlew|mvn|mvnw)\s+(?:build|compile|package|assemble)\b/.test(part) ||
      /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|typecheck)\b/.test(part)
    ) {
      best = "build";
      continue;
    }
    if (
      /^(?:eslint|prettier|biome|ruff|flake8|mypy|clippy|golangci-lint|stylelint)\b/.test(part) ||
      /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint\b/.test(part)
    ) {
      if (best === "unclassified") best = "lint";
      continue;
    }
    if (/^(?:rg|grep|findstr|select-string|jq|tail|head|cat|get-content|netstat|curl|wget)\b/.test(part)) {
      if (best === "unclassified") best = "debug";
      continue;
    }
    if (/^git\s+(?:diff|log|show|status|blame|grep)\b/.test(part)) {
      if (best === "unclassified") best = "debug";
      continue;
    }
    if (/^git\s+(?:mv|rebase|cherry-pick|revert)\b/.test(part)) {
      if (best === "unclassified") best = "refactor";
      continue;
    }
    if (/^git\b/.test(part)) {
      if (best === "unclassified") best = "git";
      continue;
    }
    if (/^(?:sed|awk|jscodeshift|ast-grep)\b/.test(part)) {
      if (best === "unclassified") best = "refactor";
    }
  }
  return best;
}

export type ModelTier = "frontier" | "balanced" | "fast" | "unknown";

/**
 * Versioned provider/family classifier with anchored variant tokens.
 * Unfamiliar providers (even with generic suffixes like "-small") return "unknown"
 * and are excluded from tier percentage denominators.
 */
export function classifyModelTier(modelName: string): ModelTier {
  const m = String(modelName || "").trim().toLowerCase();
  if (!m) return "unknown";

  const knownProvider =
    /(?:^|[-_./\s])(?:claude|anthropic|gpt|openai|o1|o3|o4|codex|gemini|deepseek|mistral|llama|qwen)(?:$|[-_./\s\d])/.test(
      m
    );
  if (!knownProvider) return "unknown";

  const isFast =
    /(?:^|[-_./\s])(?:haiku|mini|nano|lite|luna|flash|instant)(?:$|[-_./\s\d])/.test(m) ||
    (/(?:^|[-_./\s])(?:mistral|llama|qwen)(?:$|[-_./\s\d])/.test(m) &&
      /(?:^|[-_./\s])small(?:$|[-_./\s\d])/.test(m));
  if (isFast && !/(?:^|[-_./\s])(?:opus|astra|ultra)(?:$|[-_./\s\d])/.test(m)) {
    return "fast";
  }

  const isFrontier =
    /(?:^|[-_./\s])(?:opus|astra|ultra|reasoner)(?:$|[-_./\s\d])/.test(m) ||
    /(?:^|[-_./\s])(?:o1|o3)(?:$|[-_./\s])/.test(m) ||
    /(?:^|[-_./\s])o4-pro(?:$|[-_./\s])/.test(m) ||
    /(?:^|[-_./\s])gpt-(?:5|6)(?:\.\d+)?(?:$|[-_./\s])(?!.*(?:sol|luna|mini|nano))/.test(m) ||
    /(?:^|[-_./\s])gemini-(?:2\.5|3(?:\.\d+)?)-pro(?:$|[-_./\s])/.test(m) ||
    /(?:^|[-_./\s])deepseek-r1(?:$|[-_./\s])/.test(m);
  if (isFrontier) return "frontier";

  const isBalanced =
    /(?:^|[-_./\s])(?:sonnet|sol|codex)(?:$|[-_./\s\d])/.test(m) ||
    /(?:^|[-_./\s])gpt-4o(?:$|[-_./\s\d])/.test(m) ||
    /(?:^|[-_./\s])gpt-4\.1(?:$|[-_./\s])/.test(m) ||
    /(?:^|[-_./\s])gemini-(?:2\.5|3(?:\.\d+)?)(?:$|[-_./\s])(?!.*(?:pro|flash|lite|ultra))/.test(m) ||
    /(?:^|[-_./\s])deepseek-v3(?:$|[-_./\s])/.test(m);
  if (isBalanced) return "balanced";

  return "unknown";
}

export function bucketTokenVolume(totalTokens: number): TokenVolumeBucket {
  if (totalTokens >= 1_000_000_000) return "1B+";
  if (totalTokens >= 100_000_000) return "100M-1B";
  if (totalTokens >= 10_000_000) return "10M-100M";
  if (totalTokens >= 1_000_000) return "1M-10M";
  if (totalTokens >= 100_000) return "100K-1M";
  return "<100K";
}

export function assertPrivacyClean(payload: unknown): { ok: boolean; violations: string[] } {
  const violations: string[] = [];

  function walk(node: unknown, depth: number): void {
    if (depth > 16) {
      violations.push("max_depth_exceeded");
      return;
    }
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      for (const rule of FORBIDDEN_VALUE_PATTERNS) {
        if (rule.regex.test(node)) {
          violations.push(rule.code);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (NORMALIZED_FORBIDDEN_KEYS.has(normalizeKey(k))) {
          violations.push("forbidden_key");
        }
        walk(v, depth + 1);
      }
    }
  }

  walk(payload, 0);
  return { ok: violations.length === 0, violations: [...new Set(violations)] };
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(",")}}`;
}

export function computeContentDigest(payloadWithoutDigest: Record<string, unknown>): string {
  const copy = { ...payloadWithoutDigest };
  delete copy.contentDigest;
  const digest = createHash("sha256").update(canonicalStringify(copy), "utf8").digest("hex");
  return `sha256:${digest}`;
}

export const computeIntegrityHash = computeContentDigest;
