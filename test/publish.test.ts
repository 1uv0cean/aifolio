import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  authenticateViaDeviceFlow,
  loadCredentials,
  normalizeEndpoint,
  publishPortfolio,
  revokeAndClearCredentials,
  saveCredentials,
} from "../src/publish.js";
import { buildSyntheticDemoPayload, buildSyntheticDemoSubmission } from "../src/reducer.js";

const dirs: string[] = [];
function mkHome(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-pub-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("publish security & consent controls (P1-12)", () => {
  it("enforces HTTPS except loopback testing and rejects URLs with paths/creds", () => {
    expect(normalizeEndpoint("https://hyerok.com/")).toBe("https://hyerok.com");
    expect(normalizeEndpoint("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(() => normalizeEndpoint("http://example.com")).toThrow(/HTTPS/i);
    expect(() => normalizeEndpoint("https://user:pass@hyerok.com")).toThrow(/credentials/i);
    expect(() => normalizeEndpoint("https://hyerok.com/subpath")).toThrow(/path/i);
    expect(() => normalizeEndpoint("https://hyerok.com?a=1")).toThrow(/query/i);
  });

  it("rejects untrusted verification_uri from device-start", async () => {
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          device_code: "dc",
          user_code: "ABCD-1234",
          verification_uri: "https://evil.example/phish",
          interval: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    await expect(
      authenticateViaDeviceFlow({
        endpoint: "https://hyerok.com",
        fetchImpl: mockFetch as typeof fetch,
        sleepImpl: async () => {},
        maxAttempts: 1,
      })
    ).rejects.toThrow(/untrusted verification URI/i);
  });

  it("saves credentials atomically, publishes validated V2 payload, and revokes remotely on logout", async () => {
    const home = mkHome();
    saveCredentials({ endpoint: "https://hyerok.com", handle: "octocat", token: "af_test_token_1234567890" }, home);
    expect(loadCredentials("https://hyerok.com", home)?.handle).toBe("octocat");
    expect(loadCredentials("https://other.example", home)).toBeNull();

    const sub = buildSyntheticDemoSubmission();
    const payload = buildSyntheticDemoPayload();
    const calls: string[] = [];

    const pubRes = await publishPortfolio(sub, payload, {
      endpoint: "https://hyerok.com",
      token: "af_test_token_1234567890",
      fetchImpl: (async (url: string | URL) => {
        calls.push(String(url));
        return new Response(
          JSON.stringify({
            ok: true,
            handle: "octocat",
            url: "https://hyerok.com/aifolio/@octocat",
            badgeUrl: "https://hyerok.com/aifolio/badge/octocat.svg",
            ogUrl: "https://hyerok.com/aifolio/og/octocat.png",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });
    expect(pubRes.handle).toBe("octocat");
    expect(calls[0]).toBe("https://hyerok.com/api/aifolio-profile");

    const logoutRes = await revokeAndClearCredentials("https://hyerok.com", {
      homeDir: home,
      fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
    });
    expect(logoutRes).toEqual({ localRemoved: true, remoteRevoked: true });
    expect(loadCredentials("https://hyerok.com", home)).toBeNull();
  });
});
