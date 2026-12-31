import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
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

export function isBrowserEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (env.CI || env.SSH_CLIENT || env.SSH_TTY || env.SSH_CONNECTION) return false;
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  return platform === "win32" || platform === "darwin" || platform === "linux";
}

export function openBrowserUrl(rawUrl: string): Promise<void> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new Error("Refusing to open non-HTTPS URL in browser.");
  }
  const safeUrl = parsed.toString();
  if (/[\r\n"']/.test(safeUrl)) {
    throw new Error("Refusing to open malformed URL in browser.");
  }
  return new Promise((resolve, reject) => {
    let cmd: string;
    let args: string[];
    if (process.platform === "win32") {
      cmd = winSystemExe("rundll32.exe");
      args = ["url.dll,FileProtocolHandler", safeUrl];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = [safeUrl];
    } else {
      cmd = "xdg-open";
      args = [safeUrl];
    }
    execFile(cmd, args, { shell: false, timeout: 5000, windowsHide: true }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function safeEqualString(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb);
}

const BROWSER_DONE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>aifolio — Connected</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#eef1f6;font-family:ui-sans-serif,-apple-system,Segoe UI,sans-serif}
.card{max-width:420px;padding:28px;border-radius:16px;background:#13161d;border:1px solid #283040;text-align:center}
h1{margin:14px 0 8px;font-size:20px}p{margin:0;color:#b4bcd0;font-size:14px;line-height:1.5}</style></head>
<body><div class="card">
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="44" height="44"><defs><linearGradient id="g" x1="6" y1="6" x2="26" y2="26" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#6ee7b7"/><stop offset="100%" stop-color="#60a5fa"/></linearGradient></defs><rect x="1" y="1" width="30" height="30" rx="8" fill="#13161d" stroke="#283040" stroke-width="1.5"/><path d="M16 7.5L8.2 22.8H11.6L16 14.1L20.4 22.8H23.8L16 7.5Z" fill="url(#g)"/><path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="#13161d" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.8 20.6L17.4 17.6L13.3 15.1" fill="none" stroke="url(#g)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
<h1>Connected to aifolio</h1>
<p>GitHub sign-in is complete. You can close this tab and return to your terminal.</p>
</div></body></html>`;

export interface BrowserAuthOptions {
  endpoint: string;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  openImpl?: (url: string) => Promise<void>;
  onPrompt?: (info: { authUrl: string; port: number }) => void;
  timeoutMs?: number;
}

export async function authenticateViaBrowser(opts: BrowserAuthOptions): Promise<StoredCredentials> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const openImpl = opts.openImpl ?? openBrowserUrl;
  const endpoint = normalizeEndpoint(opts.endpoint);
  const timeoutMs = Math.max(1000, Math.min(300_000, opts.timeoutMs ?? 180_000));

  const state = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");

  let settled = false;
  let resolveDone!: (creds: StoredCredentials) => void;
  let rejectDone!: (err: Error) => void;
  const donePromise = new Promise<StoredCredentials>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const server = http.createServer(async (req, res) => {
    if (settled) {
      res.writeHead(410, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Login already completed.");
      return;
    }
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method !== "GET" || reqUrl.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const code = reqUrl.searchParams.get("code") || "";
      const retState = reqUrl.searchParams.get("state") || "";
      if (!code.startsWith("afc_") || !safeEqualString(retState, state)) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("Invalid login callback state or code.");
        return;
      }
      settled = true;
      const exResp = await fetchImpl(`${endpoint}/api/aifolio-auth?action=cli-exchange`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ code, code_verifier: codeVerifier, state }),
        redirect: "error",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const exData = await readJsonResponse<{
        status?: string;
        token?: string;
        user?: { handle?: string };
        error?: string;
      }>(exResp);
      if (!exResp.ok || exData.status !== "approved" || !exData.token || !exData.user?.handle) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("Failed to finish sign-in. Return to terminal.");
        rejectDone(new Error(exData.error || `Browser login exchange failed (HTTP ${exResp.status}).`));
        return;
      }
      const creds: StoredCredentials = {
        endpoint,
        handle: exData.user.handle,
        token: exData.token,
      };
      saveCredentials(creds, opts.homeDir);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(BROWSER_DONE_HTML);
      resolveDone(creds);
    } catch (err) {
      if (!settled) {
        settled = true;
      }
      try {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Login error. Return to terminal.");
      } catch {}
      rejectDone(err instanceof Error ? err : new Error(String(err)));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("Unable to bind loopback callback port.");
  }
  const authUrl = `${endpoint}/api/aifolio-auth?action=cli-login&port=${addr.port}&state=${encodeURIComponent(state)}&code_challenge=${encodeURIComponent(codeChallenge)}`;
  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectDone(new Error("Browser login timed out. Please try again or run with --device."));
    }
  }, timeoutMs);
  timer.unref?.();

  try {
    opts.onPrompt?.({ authUrl, port: addr.port });
    await openImpl(authUrl);
    return await donePromise;
  } finally {
    clearTimeout(timer);
    server.close();
  }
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
