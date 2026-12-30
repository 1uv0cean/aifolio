import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptySignal } from "../src/adapters/types.js";
import {
  authenticateViaDeviceFlow,
  clearCredentials,
  loadCredentials,
  publishPortfolio,
} from "../src/publish.js";
import { computePortfolio } from "../src/scoring.js";

const tempDirs: string[] = [];

function makeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifolio-pub-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("publish client", () => {
  it("completes device flow, persists token per endpoint, publishes, handles 401, and logs out", async () => {
    const homeDir = makeHome();
    let polls = 0;
    let prompted = false;

    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("device-start")) {
        return new Response(
          JSON.stringify({
            device_code: "dev-123",
            user_code: "WXYZ-9999",
            verification_uri: "https://github.com/login/device",
            interval: 1,
          }),
          { status: 200 }
        );
      }
      if (s.includes("device-poll")) {
        polls += 1;
        if (polls === 1) {
          return new Response(JSON.stringify({ status: "pending", error: "authorization_pending" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ status: "approved", token: "af_test_token", user: { handle: "devuser" } }),
          { status: 200 }
        );
      }
      if (s.includes("/api/aifolio-profile")) {
        const auth = new Headers(init?.headers).get("authorization");
        if (auth === "Bearer af_expired") {
          return new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            handle: "devuser",
            url: "https://hyerok.com/aifolio/@devuser",
            badgeUrl: "https://hyerok.com/aifolio/badge/devuser.svg",
            ogUrl: "https://hyerok.com/aifolio/og/devuser.png",
            updatedAt: "2026-12-30T03:00:00Z",
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${s}`);
    }) as typeof fetch;

    const creds = await authenticateViaDeviceFlow({
      endpoint: "https://hyerok.com",
      homeDir,
      fetchImpl: fakeFetch,
      sleepImpl: async () => {},
      onPrompt: ({ userCode }) => {
        prompted = userCode === "WXYZ-9999";
      },
    });
    expect(prompted).toBe(true);
    expect(creds.handle).toBe("devuser");
    expect(loadCredentials("https://hyerok.com", homeDir)?.token).toBe("af_test_token");
    expect(loadCredentials("https://other.example.com", homeDir)).toBeNull();

    const sig = createEmptySignal("claude-code", "Claude Code", "CLI");
    sig.detected = true;
    sig.sessions = 4;
    const payload = computePortfolio([sig], { window: "180d" });

    const res = await publishPortfolio(payload, {
      endpoint: "https://hyerok.com",
      token: creds.token,
      fetchImpl: fakeFetch,
    });
    expect(res.url).toBe("https://hyerok.com/aifolio/@devuser");

    await expect(
      publishPortfolio(payload, {
        endpoint: "https://hyerok.com",
        token: "af_expired",
        fetchImpl: fakeFetch,
      })
    ).rejects.toThrow(/expired/i);

    expect(clearCredentials(homeDir)).toBe(true);
    expect(loadCredentials("https://hyerok.com", homeDir)).toBeNull();
  });
});
