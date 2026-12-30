import { createHash } from "node:crypto";
import type { McpCategory } from "./schema.js";

const FORBIDDEN_KEYS = new Set([
  "prompt",
  "prompts",
  "user_message",
  "assistant_response",
  "rawPrompt",
  "rawText",
  "sourceCode",
  "codeSnippet",
  "diff",
  "cwd",
  "repository",
  "repoName",
  "filePath",
  "fullPath",
  "email",
  "apiKey",
  "accessToken",
  "secret",
  "password",
  "command",
  "stdout",
  "stderr",
]);

const FORBIDDEN_VALUE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "windows-user-path", regex: /[A-Za-z]:\\Users\\[^\\\s]+/i },
  { label: "windows-user-path-slash", regex: /[A-Za-z]:\/Users\/[^/\s]+/i },
  { label: "macos-user-path", regex: /\/Users\/[A-Za-z0-9._-]+\// },
  { label: "linux-user-path", regex: /\/home\/[A-Za-z0-9._-]+\// },
  { label: "anthropic-key", regex: /sk-ant-[A-Za-z0-9_-]{10,}/ },
  { label: "openai-style-key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: "github-token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: "github-pat", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: "aws-access-key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "slack-token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: "bearer-token", regex: /Bearer\s+[A-Za-z0-9._-]{16,}/i },
  { label: "private-key-block", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: "url-with-query", regex: /https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/i },
  {
    label: "internal-host-url",
    regex: /https?:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|localhost\b|127\.0\.0\.1\b|[^/\s]+\.internal\b)/i,
  },
];

export function categorizeMcpServer(rawName: string): McpCategory {
  const n = rawName.toLowerCase();
  if (/figma|sketch|canva|storybook|design|excalidraw/.test(n)) return "design";
  if (/github|gitlab|bitbucket|(?:^|[^a-z0-9])git(?:$|[^a-z0-9])/.test(n)) return "git";
  if (/postgres|mysql|sqlite|mongo|supabase|neon|redis|prisma|sql|oracle|mssql|database|(?:^|[^a-z0-9])(?:pg|db)(?:$|[^a-z0-9])/.test(n)) {
    return "database";
  }
  if (/playwright|puppeteer|browser|chrome|chromium|selenium|fetch|firecrawl|scrape|(?:^|[^a-z0-9])web(?:$|[^a-z0-9])|search/.test(n)) {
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

export type ShellCategory = "test" | "build" | "lint" | "git" | "debug" | "other";

export function classifyShellCommand(rawCommand: string): ShellCategory {
  const cmd = rawCommand.toLowerCase();
  if (/\b(vitest|jest|pytest|mocha|ava|cargo\s+test|go\s+test|dotnet\s+test|npm\s+(run\s+)?test|pnpm\s+(run\s+)?test|yarn\s+test|playwright|cypress)\b/.test(cmd)) {
    return "test";
  }
  if (/\b(tsc|typecheck|vite\s+build|next\s+build|tsup|esbuild|webpack|rollup|cargo\s+build|go\s+build|dotnet\s+build|gradle|mvn|npm\s+run\s+build|pnpm\s+(run\s+)?build)\b/.test(cmd)) {
    return "build";
  }
  if (/\b(eslint|prettier|biome|ruff|flake8|mypy|clippy|golangci-lint|lint|stylelint)\b/.test(cmd)) {
    return "lint";
  }
  if (/\bgit\s+(status|diff|log|commit|branch|checkout|switch|merge|rebase|stash|push|pull|fetch|show)\b/.test(cmd)) {
    return "git";
  }
  if (/\b(curl|wget|jq|grep|rg|findstr|select-string|tail|cat|get-content|logs?|debug|trace|inspect|ps|netstat)\b/.test(cmd)) {
    return "debug";
  }
  return "other";
}

export function classifyModelTier(modelName: string): "frontier" | "balanced" | "fast" {
  const m = modelName.toLowerCase();
  if (!m) return "balanced";
  if (/opus|o1\b|o3\b|gpt-5(?!-mini|-nano)|pro\b|ultra|reasoner|claude-4|max/.test(m) && !/flash|mini|haiku|nano|lite/.test(m)) {
    return "frontier";
  }
  if (/haiku|mini|flash|nano|lite|small|turbo|instant|fast/.test(m)) {
    return "fast";
  }
  return "balanced";
}

export function assertPrivacyClean(payload: unknown): { ok: boolean; violations: string[] } {
  const violations: string[] = [];

  function walk(node: unknown, path: string): void {
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      for (const rule of FORBIDDEN_VALUE_PATTERNS) {
        if (rule.regex.test(node)) {
          violations.push(`${rule.label} at ${path}`);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(k)) {
          violations.push(`forbidden-key:${k} at ${path}.${k}`);
        }
        walk(v, `${path}.${k}`);
      }
    }
  }

  walk(payload, "$");
  return { ok: violations.length === 0, violations };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function computeIntegrityHash(payloadWithoutHash: Record<string, unknown>): string {
  const copy = { ...payloadWithoutHash };
  delete copy.integrityHash;
  const digest = createHash("sha256").update(stableStringify(copy), "utf8").digest("hex");
  return `sha256:${digest}`;
}
