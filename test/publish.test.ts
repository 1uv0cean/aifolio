import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  authenticateViaBrowser,
  authenticateViaDeviceFlow,
  isBrowserEnvironment,
  loadCredentials,
  normalizeEndpoint,
  publishPortfolio,
  revokeAndClearCredentials,
  saveCredentials,
} from "../src/publish.js";
import { buildSyntheticDemoSubmission, reduceSubmissionV2 } from "../src/reducer.js";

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

  it("rejects untrusted or non-/login/device verification_uri from device-start", async () => {
    for (const badUri of [
      "https://evil.example/phish",
      "https://github.com/other/path",
      "https://github.com/login/device?evil=1",
    ]) {
      const mockFetch = async () =>
        new Response(
          JSON.stringify({ device_code: "dc", user_code: "ABCD-1234", verification_uri: badUri, interval: 1 }),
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
    }
  });

  it("saves credentials with verified owner-only ACL, re-derives digest locally, rejects synthetic_demo, and revokes on logout", async () => {
    const home = mkHome();
    saveCredentials({ endpoint: "https://hyerok.com", handle: "octocat", token: "af_test_token_1234567890" }, home);
    expect(loadCredentials("https://hyerok.com", home)?.handle).toBe("octocat");
    expect(loadCredentials("https://other.example", home)).toBeNull();

    const demoSub = buildSyntheticDemoSubmission();
    await expect(
      publishPortfolio(demoSub, undefined, {
        endpoint: "https://hyerok.com",
        token: "af_test_token_1234567890",
        fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
      })
    ).rejects.toThrow(/self_reported_local_scan/i);

    const selfSub = { ...demoSub, provenance: "self_reported_local_scan" as const };
    const expectedDigest = reduceSubmissionV2(selfSub).contentDigest;
    let sentDigest = "";

    const pubRes = await publishPortfolio(selfSub, undefined, {
      endpoint: "https://hyerok.com",
      token: "af_test_token_1234567890",
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        sentDigest = JSON.parse(String(init?.body || "{}")).contentDigest;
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
    expect(sentDigest).toBe(expectedDigest);

    const logoutRes = await revokeAndClearCredentials("https://hyerok.com", {
      homeDir: home,
      fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
    });
    expect(logoutRes).toEqual({ localRemoved: true, remoteRevoked: true });
    expect(loadCredentials("https://hyerok.com", home)).toBeNull();
  });

  it("rejects non-JSON HTML responses (e.g. security checkpoint) with a safe error (P1-12)", async () => {
    const htmlFetch = async () =>
      new Response("<!DOCTYPE html><title>Security Checkpoint</title>", {
        status: 429,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    await expect(
      authenticateViaDeviceFlow({
        endpoint: "https://hyerok.com",
        fetchImpl: htmlFetch as typeof fetch,
        sleepImpl: async () => {},
        maxAttempts: 1,
      })
    ).rejects.toThrow(/non-JSON response/i);
  });

  it("refuses non-interactive --publish without --yes before touching network", () => {
    const cliPath = path.resolve(process.cwd(), "dist", "cli.js");
    if (!fs.existsSync(cliPath)) return;
    let stderr = "";
    let status = 0;
    try {
      execFileSync(process.execPath, [cliPath, "--publish"], {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      const e = err as { status?: number; stderr?: string };
      status = e.status ?? 1;
      stderr = String(e.stderr ?? "");
    }
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/--yes/i);
  });

  it("propagates version, superseded, and currentVersion on superseded POST responses", async () => {
    const selfSub = { ...buildSyntheticDemoSubmission(), provenance: "self_reported_local_scan" as const };
    const res = await publishPortfolio(selfSub, undefined, {
      endpoint: "https://hyerok.com",
      token: "af_test_token_1234567890",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            ok: true,
            handle: "octocat",
            version: 2,
            superseded: true,
            currentVersion: 3,
            url: "https://hyerok.com/aifolio/@octocat",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as typeof fetch,
    });
    expect(res.version).toBe(2);
    expect(res.superseded).toBe(true);
    expect(res.currentVersion).toBe(3);
  });

  it("supports one-click browser OAuth loopback PKCE exchange and rejects bad state", async () => {
    const home = mkHome();
    let sentChallenge = "";
    let sentState = "";
    let sentVerifier = "";
    const creds = await authenticateViaBrowser({
      endpoint: "https://hyerok.com",
      homeDir: home,
      timeoutMs: 5000,
      openImpl: async (authUrl) => {
        const u = new URL(authUrl);
        const port = u.searchParams.get("port");
        sentChallenge = u.searchParams.get("code_challenge") || "";
        sentState = u.searchParams.get("state") || "";
        const badResp = await fetch(`http://127.0.0.1:${port}/callback?code=afc_good&state=wrong_state`);
        expect(badResp.status).toBe(400);
        const okResp = await fetch(`http://127.0.0.1:${port}/callback?code=afc_good&state=${encodeURIComponent(sentState)}`);
        expect(okResp.status).toBe(200);
        expect(await okResp.text()).toContain("Connected to aifolio");
      },
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        sentVerifier = body.code_verifier;
        expect(body.code).toBe("afc_good");
        expect(body.state).toBe(sentState);
        const derived = createHash("sha256").update(sentVerifier, "ascii").digest("base64url");
        expect(derived).toBe(sentChallenge);
        return new Response(
          JSON.stringify({ status: "approved", token: "af_browser_tok_123", user: { handle: "browser-dev" } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });
    expect(creds.handle).toBe("browser-dev");
    expect(creds.token).toBe("af_browser_tok_123");
    expect(loadCredentials("https://hyerok.com", home)?.handle).toBe("browser-dev");
  });

  it("detects headless/SSH/CI environments for Device Flow fallback", () => {
    expect(isBrowserEnvironment({ CI: "true" }, "win32")).toBe(false);
    expect(isBrowserEnvironment({ SSH_CLIENT: "1.2.3.4 22 22" }, "darwin")).toBe(false);
    expect(isBrowserEnvironment({}, "linux")).toBe(false);
    expect(isBrowserEnvironment({ DISPLAY: ":0" }, "linux")).toBe(true);
    expect(isBrowserEnvironment({}, "win32")).toBe(true);
  });
});
