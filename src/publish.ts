import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertPrivacyClean } from "./privacy.js";
import { PayloadV2Schema, SubmissionV2Schema, type PayloadV2, type SubmissionV2 } from "./schema.js";

export const DEFAULT_ENDPOINT = "https://hyerok.com";
const FETCH_TIMEOUT_MS = 15_000;
const ALLOWED_VERIFICATION_ORIGIN = "https://github.com";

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
  cachePending?: boolean;
}

export function getCredentialsPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".aifolio", "credentials.json");
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
}

export function normalizeEndpoint(raw?: string, opts: { allowLoopbackHttp?: boolean } = {}): string {
  const value = (raw || process.env.AIFOLIO_ENDPOINT || DEFAULT_ENDPOINT).trim().replace(/\/+$/, "");
  const parsed = new URL(value);
  if (parsed.username || parsed.password) {
    throw new Error("Endpoint URL must not contain credentials.");
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    throw new Error("Endpoint URL must be an origin without a path.");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Endpoint URL must not contain query or fragment parameters.");
  }
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:" && (opts.allowLoopbackHttp !== false) && isLoopbackHost(parsed.hostname)) {
    return parsed.origin;
  }
  throw new Error("HTTPS is required for publish endpoints (HTTP allowed only for loopback testing).");
}

function validateVerificationUri(raw?: string): string {
  if (!raw) return `${ALLOWED_VERIFICATION_ORIGIN}/login/device`;
  const parsed = new URL(raw);
  if (parsed.origin !== ALLOWED_VERIFICATION_ORIGIN || parsed.protocol !== "https:") {
    throw new Error("Server returned an untrusted verification URI.");
  }
  return parsed.toString();
}

function ensurePrivateDir(dirPath: string): void {
  if (fs.existsSync(dirPath)) {
    const lst = fs.lstatSync(dirPath);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error("Credentials directory is not a regular directory.");
    }
  } else {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore POSIX chmod limitations on Windows.
  }
}

export function loadCredentials(endpoint: string, homeDir = os.homedir()): StoredCredentials | null {
  try {
    const normalized = normalizeEndpoint(endpoint);
    const filePath = getCredentialsPath(homeDir);
    if (!fs.existsSync(filePath)) return null;
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredCredentials>;
    if (!raw.token || !raw.handle || raw.endpoint !== normalized) return null;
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
  const normalized = normalizeEndpoint(creds.endpoint);
  const filePath = getCredentialsPath(homeDir);
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);

  const tmpPath = path.join(dir, `.credentials-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ endpoint: normalized, handle: creds.handle, token: creds.token }, null, 2),
      { encoding: "utf8", mode: 0o600, flag: "wx" }
    );
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Ignore chmod limits on Windows.
    }
    if (process.platform === "win32" && process.env.USERNAME) {
      try {
        execFileSync(
          "icacls",
          [filePath, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:(R,W)`],
          { stdio: "ignore", timeout: 3000 }
        );
      } catch {
        // Best-effort Windows ACL hardening.
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

export function clearCredentials(homeDir = os.homedir()): boolean {
  const filePath = getCredentialsPath(homeDir);
  if (!fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}

export async function revokeAndClearCredentials(
  endpoint: string,
  opts: { homeDir?: string; fetchImpl?: typeof fetch } = {}
): Promise<{ localRemoved: boolean; remoteRevoked: boolean }> {
  const normalized = normalizeEndpoint(endpoint);
  const creds = loadCredentials(normalized, opts.homeDir);
  let remoteRevoked = false;
  if (creds) {
    const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    try {
      const resp = await fetchImpl(`${normalized}/api/aifolio-auth?action=logout`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${creds.token}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      remoteRevoked = resp.ok;
    } catch {
      remoteRevoked = false;
    }
  }
  const localRemoved = clearCredentials(opts.homeDir);
  return { localRemoved, remoteRevoked };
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
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const startData = (await startResp.json().catch(() => ({}))) as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
  };
  if (!startResp.ok || !startData.device_code || !startData.user_code) {
    throw new Error(startData.error || `Failed to start login (HTTP ${startResp.status}).`);
  }

  const verificationUri = validateVerificationUri(startData.verification_uri);
  const expiresInSec = Math.min(900, Math.max(30, Number(startData.expires_in) || 600));
  const deadlineMs = Date.now() + expiresInSec * 1000;
  let intervalMs = Math.max(1, Math.min(30, Number(startData.interval) || 5)) * 1000;
  opts.onPrompt?.({ verificationUri, userCode: startData.user_code });

  const maxAttempts = opts.maxAttempts ?? Math.ceil(expiresInSec / 5) + 5;
  for (let i = 0; i < maxAttempts && Date.now() < deadlineMs; i++) {
    await sleepImpl(intervalMs);
    const pollResp = await fetchImpl(`${endpoint}/api/aifolio-auth?action=device-poll`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ device_code: startData.device_code }),
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const pollData = (await pollResp.json().catch(() => ({}))) as {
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
      intervalMs = Math.min(30_000, intervalMs + 5000);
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

/**
 * Validates and privacy-audits the canonical SubmissionV2 (and derived PayloadV2)
 * before sending ANY bytes over the network.
 */
export async function publishPortfolio(
  submission: SubmissionV2,
  payload: PayloadV2,
  opts: PublishOptions
): Promise<PublishResult> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const endpoint = normalizeEndpoint(opts.endpoint);

  // Strict pre-flight validation + privacy audit (never trust caller objects!).
  const cleanSubmission = SubmissionV2Schema.parse(submission);
  const cleanPayload = PayloadV2Schema.parse(payload);
  const auditSub = assertPrivacyClean(cleanSubmission);
  const auditPay = assertPrivacyClean(cleanPayload);
  if (!auditSub.ok || !auditPay.ok) {
    const codes = [...new Set([...auditSub.violations, ...auditPay.violations])].join(",");
    throw new Error(`Privacy check blocked publication (${codes}).`);
  }

  const bodyStr = JSON.stringify({
    submission: cleanSubmission,
    contentDigest: cleanPayload.contentDigest,
  });
  if (Buffer.byteLength(bodyStr, "utf8") > 65_536) {
    throw new Error("Serialized payload exceeds the 64 KiB publication limit.");
  }

  const resp = await fetchImpl(`${endpoint}/api/aifolio-profile`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.token}`,
    },
    body: bodyStr,
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
    ...(data.cachePending ? { cachePending: true } : {}),
  };
}
