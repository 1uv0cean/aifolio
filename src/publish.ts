import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PayloadV1 } from "./schema.js";

export const DEFAULT_ENDPOINT = "https://hyerok.com";

export interface StoredCredentials {
  endpoint: string;
  handle: string;
  token: string;
}

export interface PublishResult {
  ok: boolean;
  handle: string;
  url: string;
  badgeUrl: string;
  ogUrl: string;
  updatedAt: string;
}

export function getCredentialsPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".aifolio", "credentials.json");
}

export function normalizeEndpoint(raw?: string): string {
  const value = (raw || process.env.AIFOLIO_ENDPOINT || DEFAULT_ENDPOINT).trim().replace(/\/+$/, "");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Invalid endpoint protocol. Use https:// or http://.");
  }
  return parsed.origin;
}

export function loadCredentials(endpoint: string, homeDir = os.homedir()): StoredCredentials | null {
  try {
    const filePath = getCredentialsPath(homeDir);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredCredentials>;
    if (!raw.token || !raw.handle || raw.endpoint !== endpoint) return null;
    return {
      endpoint: raw.endpoint,
      handle: raw.handle,
      token: raw.token,
    };
  } catch {
    return null;
  }
}

export function saveCredentials(creds: StoredCredentials, homeDir = os.homedir()): void {
  const filePath = getCredentialsPath(homeDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(creds, null, 2), { encoding: "utf8", mode: 0o600 });
}

export function clearCredentials(homeDir = os.homedir()): boolean {
  const filePath = getCredentialsPath(homeDir);
  if (!fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DeviceFlowOptions {
  endpoint: string;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  onPrompt?: (info: { verificationUri: string; userCode: string }) => void;
  maxAttempts?: number;
}

export async function authenticateViaDeviceFlow(opts: DeviceFlowOptions): Promise<StoredCredentials> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const sleepImpl = opts.sleepImpl ?? defaultSleep;
  const endpoint = normalizeEndpoint(opts.endpoint);

  const startResp = await fetchImpl(`${endpoint}/api/aifolio-auth?action=device-start`, {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  const startData = (await startResp.json()) as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    interval?: number;
    error?: string;
  };
  if (!startResp.ok || !startData.device_code || !startData.user_code) {
    throw new Error(startData.error || `Failed to start login (HTTP ${startResp.status}).`);
  }

  const verificationUri = startData.verification_uri || "https://github.com/login/device";
  let intervalMs = Math.max(1, Number(startData.interval) || 5) * 1000;
  opts.onPrompt?.({ verificationUri, userCode: startData.user_code });

  const maxAttempts = opts.maxAttempts ?? 120;
  for (let i = 0; i < maxAttempts; i++) {
    await sleepImpl(intervalMs);
    const pollResp = await fetchImpl(`${endpoint}/api/aifolio-auth?action=device-poll`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ device_code: startData.device_code }),
    });
    const pollData = (await pollResp.json()) as {
      status?: string;
      token?: string;
      user?: { handle?: string };
      error?: string;
      error_description?: string;
    };
    if (!pollResp.ok) {
      throw new Error(pollData.error || `Login verification failed (HTTP ${pollResp.status}).`);
    }
    if (pollData.status === "approved" && pollData.token && pollData.user?.handle) {
      const creds: StoredCredentials = {
        endpoint,
        handle: pollData.user.handle,
        token: pollData.token,
      };
      saveCredentials(creds, opts.homeDir);
      return creds;
    }
    if (pollData.error === "slow_down") {
      intervalMs += 5000;
    } else if (pollData.error && pollData.error !== "authorization_pending") {
      throw new Error(pollData.error_description || pollData.error);
    }
  }

  throw new Error("GitHub login timed out. Please try again.");
}

export interface PublishOptions {
  endpoint: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export async function publishPortfolio(
  payload: PayloadV1,
  opts: PublishOptions
): Promise<PublishResult> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const endpoint = normalizeEndpoint(opts.endpoint);

  const resp = await fetchImpl(`${endpoint}/api/aifolio-profile`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.token}`,
    },
    body: JSON.stringify({ payload }),
  });

  const data = (await resp.json().catch(() => ({}))) as Partial<PublishResult> & { error?: string };
  if (resp.status === 401) {
    const err = new Error("Saved login expired or was revoked. Run `npx aifolio --logout` and try again.");
    (err as Error & { status?: number }).status = 401;
    throw err;
  }
  if (!resp.ok || !data.url || !data.handle) {
    throw new Error(data.error || `Publish failed (HTTP ${resp.status}).`);
  }

  return {
    ok: true,
    handle: data.handle,
    url: data.url,
    badgeUrl: data.badgeUrl || `${endpoint}/aifolio/badge/${data.handle}.svg`,
    ogUrl: data.ogUrl || `${endpoint}/aifolio/og/${data.handle}.png`,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}
