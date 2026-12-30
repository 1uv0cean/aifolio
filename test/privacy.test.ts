import { describe, expect, it } from "vitest";
import {
  assertPrivacyClean,
  categorizeMcpServer,
  classifyModelTier,
  classifyShellCommand,
  computeContentDigest,
} from "../src/privacy.js";

describe("privacy & classification v2.1", () => {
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

  it("classifies known model families accurately and marks unfamiliar -small as unknown (P1-5)", () => {
    expect(classifyModelTier("gemini-2.5-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-3-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-3.1-pro")).toBe("frontier");
    expect(classifyModelTier("gemini-2.5-flash")).toBe("fast");
    expect(classifyModelTier("gemini-3.8-flash")).toBe("fast");
    expect(classifyModelTier("gemini-2.5")).toBe("balanced");
    expect(classifyModelTier("claude-4-sonnet")).toBe("balanced");
    expect(classifyModelTier("claude-sonnet-4-6")).toBe("balanced");
    expect(classifyModelTier("claude-opus-4-6")).toBe("frontier");
    expect(classifyModelTier("claude-haiku-4-5")).toBe("fast");
    expect(classifyModelTier("gpt-6.3-astra")).toBe("frontier");
    expect(classifyModelTier("gpt-6.2-sol")).toBe("balanced");
    expect(classifyModelTier("gpt-6-luna")).toBe("fast");
    expect(classifyModelTier("gpt-5")).toBe("frontier");
    expect(classifyModelTier("gpt-5-mini")).toBe("fast");
    expect(classifyModelTier("mistral-small-2503")).toBe("fast");
    expect(classifyModelTier("o3")).toBe("frontier");
    expect(classifyModelTier("o4-pro")).toBe("frontier");

    // Unknown providers excluded from denominator
    expect(classifyModelTier("")).toBe("unknown");
    expect(classifyModelTier("custom-local-v1")).toBe("unknown");
    expect(classifyModelTier("acme-small")).toBe("unknown");
  });

  it("classifies shell commands with exact subcommands (mvn/gradle clean != build) (P1-7)", () => {
    expect(classifyShellCommand("npm run test")).toBe("test");
    expect(classifyShellCommand("vitest run")).toBe("test");
    expect(classifyShellCommand("node --test test/a.mjs")).toBe("test");
    expect(classifyShellCommand("mvn test")).toBe("test");
    expect(classifyShellCommand("gradle check")).toBe("test");
    expect(classifyShellCommand("mvn package")).toBe("build");
    expect(classifyShellCommand("mvn clean")).toBe("unclassified");
    expect(classifyShellCommand("tsc --noEmit")).toBe("build");
    expect(classifyShellCommand("npm run lint")).toBe("lint");
    expect(classifyShellCommand("git status")).toBe("debug");
    expect(classifyShellCommand("git diff --stat")).toBe("debug");
    expect(classifyShellCommand("git mv a.ts b.ts")).toBe("refactor");
    expect(classifyShellCommand("echo hello world")).toBe("unclassified");
  });

  it("passes positive controls (https URLs) and blocks leak categories with fixed rule codes (P0-2)", () => {
    // Positive controls: ordinary HTTPS URLs MUST NOT trigger windows_path_slash!
    expect(assertPrivacyClean({ link: "https://hyerok.com/aifolio/" })).toEqual({ ok: true, violations: [] });
    expect(assertPrivacyClean({ link: "https://github.com/1uv0cean/aifolio" })).toEqual({ ok: true, violations: [] });
    expect(assertPrivacyClean({ version: "2.1.0", name: "aifolio" })).toEqual({ ok: true, violations: [] });

    const cases: Array<[string, string, string]> = [
      ["non-home windows path", "C:\\Projects\\secret-app\\index.ts", "windows_path"],
      ["windows slash path", "C:/Projects/secret-app/index.ts", "windows_path_slash"],
      ["non-home posix path", "/private/var/secret/file.ts", "posix_abs_path"],
      ["unc path", "\\\\corp-server\\share\\file", "unc_path"],
      ["email", "dev@example-corp.com", "email_address"],
      ["project key", "sk-proj-1234567890abcdefghijklmnop", "openai_key"],
      ["aifolio token", "af_1234567890abcdefghijklmnop", "aifolio_token"],
      ["short dotted token", "abc123.def456.ghi789", "dotted_secret"],
      ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmnopqrst", "jwt_token"],
      ["private url without query", "https://git.corp.internal/org/repo", "private_url"],
      ["npm token", "npm_1234567890abcdefghijklmnop", "npm_token"],
    ];

    for (const [label, sample, code] of cases) {
      const res = assertPrivacyClean({ field: sample });
      expect(res.ok, `${label} should be blocked`).toBe(false);
      expect(res.violations, `${label} should report ${code}`).toContain(code);
      expect(res.violations.join(",")).not.toContain(sample);
    }

    expect(assertPrivacyClean({ raw_prompt: "hello" }).ok).toBe(false);
    expect(assertPrivacyClean({ "client-secret": "x" }).ok).toBe(false);
    expect(assertPrivacyClean({ Note: "plain" }).ok).toBe(false);
  });

  it("computes deterministic contentDigest independent of key order", () => {
    const a = computeContentDigest({ b: 2, a: 1, contentDigest: "sha256:ignored" });
    const b = computeContentDigest({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
