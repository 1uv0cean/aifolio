import { describe, expect, it } from "vitest";
import {
  assertPrivacyClean,
  categorizeMcpServer,
  classifyModelTier,
  classifyShellCommand,
  computeContentDigest,
} from "../src/privacy.js";

describe("privacy & classification v2", () => {
  it("categorizes MCP servers without exposing raw names", () => {
    expect(categorizeMcpServer("figma-local")).toBe("design");
    expect(categorizeMcpServer("github")).toBe("git");
    expect(categorizeMcpServer("my_pg_ro")).toBe("database");
    expect(categorizeMcpServer("playwright-mcp")).toBe("browser");
    expect(categorizeMcpServer("context7")).toBe("docs");
    expect(categorizeMcpServer("aws-ecs")).toBe("cloud");
    expect(categorizeMcpServer("slack")).toBe("comms");
    expect(categorizeMcpServer("mystery-internal-tool")).toBe("other");
  });

  it("classifies modern model families accurately without substring false positives (P1-5)", () => {
    // Gemini MUST NOT match 'mini'!
    expect(classifyModelTier("gemini-2.5-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-3-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-3.1-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-2.5-flash")).toBe("fast");
    expect(classifyModelTier("gemini-3.8-flash")).toBe("fast");
    expect(classifyModelTier("gemini-2.5")).toBe("balanced");

    // Claude 4.x orderings
    expect(classifyModelTier("claude-4-sonnet")).toBe("balanced");
    expect(classifyModelTier("claude-sonnet-4-6")).toBe("balanced");
    expect(classifyModelTier("claude-opus-4-6")).toBe("frontier");
    expect(classifyModelTier("claude-haiku-4-5")).toBe("fast");

    // GPT-5 / GPT-6 families
    expect(classifyModelTier("gpt-6.3-astra")).toBe("frontier");
    expect(classifyModelTier("gpt-6.2-sol")).toBe("balanced");
    expect(classifyModelTier("gpt-6-luna")).toBe("fast");
    expect(classifyModelTier("gpt-5")).toBe("frontier");
    expect(classifyModelTier("gpt-5-mini")).toBe("fast");
    expect(classifyModelTier("o3")).toBe("frontier");
    expect(classifyModelTier("o4-pro")).toBe("frontier");

    // Unknown strings excluded from denominator
    expect(classifyModelTier("")).toBe("unknown");
    expect(classifyModelTier("custom-local-v1")).toBe("unknown");
  });

  it("classifies shell commands using primary tokens without labeling git status as refactor (P1-7)", () => {
    expect(classifyShellCommand("npm run test")).toBe("test");
    expect(classifyShellCommand("vitest run")).toBe("test");
    expect(classifyShellCommand("node --test test/a.mjs")).toBe("test");
    expect(classifyShellCommand("tsc --noEmit")).toBe("build");
    expect(classifyShellCommand("npm run lint")).toBe("lint");
    expect(classifyShellCommand("git status")).toBe("debug");
    expect(classifyShellCommand("git diff --stat")).toBe("debug");
    expect(classifyShellCommand("git mv a.ts b.ts")).toBe("refactor");
    expect(classifyShellCommand("echo hello world")).toBe("unclassified");
    expect(classifyShellCommand("my-custom-script")).toBe("unclassified");
  });

  it("blocks all 7 R1 privacy leak categories with fixed rule codes only (P0-2)", () => {
    const cases: Array<[string, string]> = [
      ["non-home windows path", "C:\\Projects\\secret-app\\index.ts"],
      ["non-home posix path", "/private/var/secret/file.ts"],
      ["unc path", "\\\\corp-server\\share\\file"],
      ["email", "dev@example-corp.com"],
      ["project key", "sk-proj-1234567890abcdefghijklmnop"],
      ["aifolio token", "af_1234567890abcdefghijklmnop"],
      ["jwt/dotted", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmnopqrst"],
      ["private url without query", "https://git.corp.internal/org/repo"],
      ["npm token", "npm_1234567890abcdefghijklmnop"],
    ];

    for (const [label, sample] of cases) {
      const res = assertPrivacyClean({ field: sample });
      expect(res.ok, `${label} should be blocked`).toBe(false);
      // Error codes must NEVER echo the sensitive value itself!
      expect(res.violations.join(",")).not.toContain(sample);
    }

    // Normalized forbidden keys
    expect(assertPrivacyClean({ "raw_prompt": "hello" }).ok).toBe(false);
    expect(assertPrivacyClean({ "client-secret": "x" }).ok).toBe(false);
    expect(assertPrivacyClean({ "Note": "plain" }).ok).toBe(false);
  });

  it("computes deterministic contentDigest independent of key order", () => {
    const a = computeContentDigest({ b: 2, a: 1, contentDigest: "sha256:ignored" });
    const b = computeContentDigest({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
