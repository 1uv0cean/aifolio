import { describe, expect, it } from "vitest";
import {
  assertPrivacyClean,
  categorizeMcpServer,
  classifyModelTier,
  classifyShellCommand,
  computeIntegrityHash,
} from "../src/privacy.js";

describe("privacy helpers", () => {
  it("categorizes MCP servers into safe generic buckets without leaking private names", () => {
    expect(categorizeMcpServer("gitlab_9e83ddbe")).toBe("git");
    expect(categorizeMcpServer("internal-postgres-prod")).toBe("database");
    expect(categorizeMcpServer("playwright-mcp")).toBe("browser");
    expect(categorizeMcpServer("company-notion-wiki")).toBe("docs");
    expect(categorizeMcpServer("figma-design")).toBe("design");
    expect(categorizeMcpServer("aws-infra-helper")).toBe("cloud");
    expect(categorizeMcpServer("slack-alerts")).toBe("comms");
    expect(categorizeMcpServer("secret_hos21_internal_tool")).toBe("other");
  });

  it("classifies shell commands locally into coarse categories", () => {
    expect(classifyShellCommand("pnpm vitest run test/foo.test.ts")).toBe("test");
    expect(classifyShellCommand("npx tsc --noEmit")).toBe("build");
    expect(classifyShellCommand("eslint src/")).toBe("lint");
    expect(classifyShellCommand("git status")).toBe("git");
    expect(classifyShellCommand("grep -r error logs/")).toBe("debug");
    expect(classifyShellCommand("echo hello")).toBe("other");
  });

  it("classifies model tiers consistently", () => {
    expect(classifyModelTier("claude-opus-4-6")).toBe("frontier");
    expect(classifyModelTier("claude-sonnet-4-6")).toBe("balanced");
    expect(classifyModelTier("claude-haiku-4-5")).toBe("fast");
    expect(classifyModelTier("gemini-2.5-flash")).toBe("fast");
    expect(classifyModelTier("gpt-5-mini")).toBe("fast");
  });

  it("blocks paths, secrets, query URLs, and forbidden keys", () => {
    const clean = { ok: true, privacy: { promptsIncluded: false, sourceCodeIncluded: false } };
    expect(assertPrivacyClean(clean)).toEqual({ ok: true, violations: [] });

    const dirtyWinPath = { note: "C:\\Users\\alice\\secret-repo" };
    expect(assertPrivacyClean(dirtyWinPath).ok).toBe(false);

    const dirtyUnixPath = { note: "/Users/alice/projects/app" };
    expect(assertPrivacyClean(dirtyUnixPath).ok).toBe(false);

    const dirtyKey = { note: "sk-ant-api03-1234567890abcdef" };
    expect(assertPrivacyClean(dirtyKey).ok).toBe(false);

    const dirtyGh = { note: "ghp_1234567890abcdefghij123456" };
    expect(assertPrivacyClean(dirtyGh).ok).toBe(false);

    const dirtyPromptKey = { prompt: "hello" };
    expect(assertPrivacyClean(dirtyPromptKey).ok).toBe(false);

    const dirtyUrl = { url: "https://internal.example.com/api?token=abc" };
    expect(assertPrivacyClean(dirtyUrl).ok).toBe(false);
  });

  it("produces deterministic SHA-256 integrity hashes independent of key order", () => {
    const h1 = computeIntegrityHash({ a: 1, b: { x: 2, y: 3 } });
    const h2 = computeIntegrityHash({ b: { y: 3, x: 2 }, a: 1, integrityHash: "ignored" });
    expect(h1).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
  });
});
