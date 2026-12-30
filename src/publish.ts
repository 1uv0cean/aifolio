import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertPrivacyClean } from "./privacy.js";
import { reduceSubmissionV2 } from "./reducer.js";
import { SubmissionV2Schema, type PayloadV2, type SubmissionV2 } from "./schema.js";

export const DEFAULT_ENDPOINT = "https://hyerok.com";
const FETCH_TIMEOUT_MS = 15_000;
const ALLOWED_VERIFICATION_URI = "https://github.com/login/device";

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
  version?: number;
  superseded?: boolean;
  currentVersion?: number;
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
  if (parsed.protocol === "http:" && opts.allowLoopbackHttp !== false && isLoopbackHost(parsed.hostname)) {
    return parsed.origin;
  }
  throw new Error("HTTPS is required for publish endpoints (HTTP allowed only for loopback testing).");
}

function validateVerificationUri(raw?: string): string {
  if (!raw) return ALLOWED_VERIFICATION_URI;
  const parsed = new URL(raw);
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== "https://github.com" ||
    parsed.pathname !== "/login/device" ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("Server returned an untrusted verification URI.");
  }
  return ALLOWED_VERIFICATION_URI;
}

function winSystemExe(name: string): string {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}

function getCurrentWindowsSid(): { sid: string } {
  const raw = execFileSync(winSystemExe("whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    timeout: 3000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const sidMatch = raw.match(/S-1-[0-9-]+/);
  if (!sidMatch) {
    throw new Error("Unable to determine current Windows user SID for credential ACL hardening.");
  }
  return { sid: sidMatch[0] };
}

function applyAndVerifyWindowsAcl(targetPath: string): void {
  const { sid } = getCurrentWindowsSid();
  const icacls = winSystemExe("icacls.exe");
  execFileSync(icacls, [targetPath, "/inheritance:r", "/grant:r", `*${sid}:(R,W)`], {
    stdio: "ignore",
    timeout: 3000,
  });
  // Verify effective DACL strictly by SID via locale-independent SDDL export!
  const sddlPath = path.join(
    path.dirname(targetPath),
    `.acl-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
  );
  try {
    execFileSync(icacls, [targetPath, "/save", sddlPath], {
      stdio: "ignore",
      timeout: 3000,
    });
    const rawBuf = fs.readFileSync(sddlPath);
    const sddlText =
      rawBuf.length >= 2 && rawBuf[0] === 0xff && rawBuf[1] === 0xfe
        ? rawBuf.subarray(2).toString("utf16le")
        : rawBuf.toString("utf16le");
    const dMatch = sddlText.match(/D:([A-Z]*)\(([^)]+(?:\)\([^)]+)*)\)/);
    if (!dMatch || !dMatch[1].includes("P")) {
      throw new Error("Credential file ACL verification failed (DACL is not protected).");
    }
    const aces = dMatch[2].split(")(");
    if (aces.length === 0) {
      throw new Error("Credential file ACL verification failed (empty DACL).");
    }
    for (const ace of aces) {
      const parts = ace.split(";");
      const trustee = (parts[5] || "").trim();
      if (trustee !== sid) {
        throw new Error("Credential file ACL verification failed (unexpected ACE principal).");
      }
    }
  } finally {
    try {
      fs.rmSync(sddlPath, { force: true });
    } catch {
      // Ignore temp SDDL cleanup error.
    }
  }
}

async function readJsonResponse<T>(resp: Response): Promise<T> {
  const ctype = (resp.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("application/json")) {
    throw new Error(
      "Server returned a non-JSON response (service unavailable or interactive security checkpoint). Please retry later."
    );
  }
  return (await resp.json()) as T;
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
    // POSIX chmod is best-effort on Windows; per-file ACLs are verified below.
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
  let renamed = false;
  try {
    // 1) Create empty temp file, harden & verify owner-only ACL BEFORE writing any secret bytes!
    fs.writeFileSync(tmpPath, "", { encoding: "utf8", mode: 0o600, flag: "wx" });
    if (process.platform === "win32") {
      applyAndVerifyWindowsAcl(tmpPath);
    } else {
      fs.chmodSync(tmpPath, 0o600);
    }
    // 2) Write secret bytes only after owner-only permissions are confirmed.
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ endpoint: normalized, handle: creds.handle, token: creds.token }, null, 2),
      { encoding: "utf8" }
    );
    fs.renameSync(tmpPath, filePath);
    renamed = true;
    if (process.platform === "win32") {
      applyAndVerifyWindowsAcl(filePath);
    } else {
      fs.chmodSync(filePath, 0o600);
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup error.
    }
    if (renamed) {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {
        // Ignore cleanup error.
      }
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
  const startData = await readJsonResponse<{
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
  }>(startResp);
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
    const pollData = await readJsonResponse<{
      status?: string;
      token?: string;
      user?: { handle?: string };
      error?: string;
      error_description?: string;
    }>(pollResp);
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
 * Validates SubmissionV2 and freshly re-derives canonical PayloadV2 locally
 * before sending any bytes over the network (ignores any stale caller digest).
 */
export async function publishPortfolio(
  submission: SubmissionV2,
  _payload: PayloadV2 | undefined,
  opts: PublishOptions
): Promise<PublishResult> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const endpoint = normalizeEndpoint(opts.endpoint);

  const cleanSubmission = SubmissionV2Schema.parse(submission);
  if (cleanSubmission.provenance !== "self_reported_local_scan") {
    throw new Error("Only self_reported_local_scan submissions may be published.");
  }
  const derived = reduceSubmissionV2(cleanSubmission);
  const auditSub = assertPrivacyClean(cleanSubmission);
  const auditPay = assertPrivacyClean(derived);
  if (!auditSub.ok || !auditPay.ok) {
    const codes = [...new Set([...auditSub.violations, ...auditPay.violations])].join(",");
    throw new Error(`Privacy check blocked publication (${codes}).`);
  }

  const bodyStr = JSON.stringify({
    submission: cleanSubmission,
    contentDigest: derived.contentDigest,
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

  const data = await readJsonResponse<Partial<PublishResult> & { error?: string }>(resp);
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
    ...(typeof data.version === "number" ? { version: data.version } : {}),
    ...(data.superseded === true ? { superseded: true } : {}),
    ...(typeof data.currentVersion === "number" ? { currentVersion: data.currentVersion } : {}),
    ...(data.cachePending ? { cachePending: true } : {}),
  };
}
