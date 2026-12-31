import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { buildDefaultScanOptions, runAllAdapters, windowToStartMs } from "./adapters/index.js";
import { collectGitCrossCheck } from "./git-signal.js";
import {
  authenticateViaBrowser,
  authenticateViaDeviceFlow,
  DEFAULT_ENDPOINT,
  isBrowserEnvironment,
  loadCredentials,
  normalizeEndpoint,
  publishPortfolio,
  revokeAndClearCredentials,
} from "./publish.js";
import { reduceSubmissionV2 } from "./reducer.js";
import { renderBadgeSvg } from "./render/badge.js";
import { renderPortfolioHtml } from "./render/html.js";
import { clearScanCache } from "./scan-cache.js";
import {
  CLI_VERSION,
  LangOptionSchema,
  ToolIdSchema,
  WindowOptionSchema,
  type LangOption,
  type SubmissionV2,
  type ToolId,
  type WindowOption,
} from "./schema.js";
import { buildSubmissionFromSignals } from "./scoring.js";
import { formatTerminalSummary } from "./terminal.js";

interface CliArgs {
  local: boolean;
  publish: boolean;
  device: boolean;
  logout: boolean;
  clearCache: boolean;
  noCache: boolean;
  yes: boolean;
  endpoint: string;
  json: boolean;
  outDir: string;
  period: WindowOption;
  lang: LangOption;
  withGit: boolean;
  showCost: boolean;
  excludeTools: ToolId[];
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    local: false,
    publish: false,
    device: false,
    logout: false,
    clearCache: false,
    noCache: false,
    yes: false,
    endpoint: DEFAULT_ENDPOINT,
    json: false,
    outDir: path.resolve(process.cwd(), "aifolio-output"),
    period: "180d",
    lang: "en",
    withGit: false,
    showCost: false,
    excludeTools: [],
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--local") args.local = true;
    else if (a === "--publish") args.publish = true;
    else if (a === "--device") args.device = true;
    else if (a === "--logout") args.logout = true;
    else if (a === "--clear-cache") args.clearCache = true;
    else if (a === "--no-cache") args.noCache = true;
    else if (a === "--yes" || a === "-y") args.yes = true;
    else if (a === "--json") args.json = true;
    else if (a === "--with-git") args.withGit = true;
    else if (a === "--show-cost") args.showCost = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--version" || a === "-v") args.version = true;
    else if (a === "--endpoint" && argv[i + 1]) {
      args.endpoint = normalizeEndpoint(argv[++i]);
    } else if (a === "--out" && argv[i + 1]) {
      args.outDir = path.resolve(argv[++i]);
    } else if (a === "--period" && argv[i + 1]) {
      const parsed = WindowOptionSchema.safeParse(argv[++i]);
      if (!parsed.success) throw new Error("Invalid --period. Use 90d, 180d, 365d, or all.");
      args.period = parsed.data;
    } else if (a === "--lang" && argv[i + 1]) {
      const parsed = LangOptionSchema.safeParse(argv[++i]);
      if (!parsed.success) throw new Error("Invalid --lang. Use en or ko.");
      args.lang = parsed.data;
    } else if (a === "--exclude-tool" && argv[i + 1]) {
      const parsed = ToolIdSchema.safeParse(argv[++i]);
      if (!parsed.success) throw new Error("Invalid --exclude-tool id.");
      if (!args.excludeTools.includes(parsed.data)) args.excludeTools.push(parsed.data);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }

  return args;
}

function printHelp(): void {
  process.stdout.write(`
aifolio v${CLI_VERSION} — Self-reported AI coding workflow portfolio CLI (Methodology v2.1)

Usage:
  aifolio [options]

Options:
  --publish              Sign in via GitHub (one-click browser, auto fallback to Device Flow) and publish
  --device               Use GitHub 8-digit Device Flow instead of one-click browser sign-in
  --endpoint <url>       Override publish server HTTPS origin (default: ${DEFAULT_ENDPOINT})
  --yes, -y              Explicitly confirm publish consent (required for non-interactive --publish)
  --exclude-tool <id>    Exclude a tool locally BEFORE aggregation/upload (repeatable)
  --logout               Revoke remote CLI token (when online) and remove local credentials
  --no-cache             Disable incremental local aggregate cache for this run
  --clear-cache          Delete saved local aggregate cache and exit
  --local                Save offline aifolio.html, aifolio-badge.svg, and aifolio.json
  --out <dir>            Output directory (default: ./aifolio-output)
  --json                 Print self-reported JSON payload only to stdout (no network)
  --period <window>      90d | 180d | 365d | all (default: 180d)
  --lang <en|ko>         Initial display language in HTML (default: en)
  --with-git             Include current-repo, all-author git commit/test ratio (unscored)
  --show-cost            Include coarse largest-tool token bucket (hidden by default)
  -v, --version          Print version
  -h, --help             Show help
`);
}

function saveLocalArtifacts(
  outDir: string,
  payload: ReturnType<typeof reduceSubmissionV2>,
  lang: LangOption
): { htmlPath: string; badgePath: string; jsonPath: string } {
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, "aifolio.html");
  const badgePath = path.join(outDir, "aifolio-badge.svg");
  const jsonPath = path.join(outDir, "aifolio.json");

  fs.writeFileSync(htmlPath, renderPortfolioHtml(payload, { lang }), "utf8");
  fs.writeFileSync(badgePath, renderBadgeSvg(payload), "utf8");
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), "utf8");

  return { htmlPath, badgePath, jsonPath };
}

function printPublishDisclosure(
  endpoint: string,
  submission: SubmissionV2,
  payload: ReturnType<typeof reduceSubmissionV2>,
  excluded: ToolId[]
): void {
  process.stdout.write(`\n  Publish disclosure:\n`);
  process.stdout.write(`    Destination : ${endpoint}/api/aifolio-profile\n`);
  process.stdout.write(`    Linked ID   : Your GitHub account (default visibility: public; indexed)\n`);
  process.stdout.write(
    `    Data sent   : Daily session dates/counts (${submission.windowStart}..${submission.windowEnd}), tool IDs/modes, harness counts, model-tier counts, workflow ratios, per-tool scan coverage${submission.gitCrossCheck ? ", current-repo all-author git stats" : ""}${submission.privacy.costAndTokensHidden ? "" : ", largest-tool token bucket"}\n`
  );
  process.stdout.write(`    Never sent  : Prompts, source code, file/repo paths, raw MCP names, emails\n`);
  process.stdout.write(`    Retention   : CLI token lasts up to 90d; revoke all tokens or delete anytime in dashboard\n`);
  if (excluded.length > 0) {
    process.stdout.write(`    Excluded    : ${excluded.join(", ")} (removed locally before aggregation/upload)\n`);
  }
  if (payload.eligibility.excludedMetadataTools.length > 0) {
    process.stdout.write(`    Unscored    : ${payload.eligibility.excludedMetadataTools.join(", ")} (metadata inventory only)\n`);
  }
  process.stdout.write("\n");
}

async function runPublish(
  submission: SubmissionV2,
  payload: ReturnType<typeof reduceSubmissionV2>,
  args: CliArgs
): Promise<void> {
  if (!args.yes) {
    printPublishDisclosure(args.endpoint, submission, payload, args.excludeTools);
    if (!process.stdin.isTTY) {
      throw new Error("Non-interactive publish requires --yes to explicitly confirm upload consent.");
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const confirm = (await rl.question(`  Upload aggregates to ${args.endpoint}? [y/N] > `)).trim().toLowerCase();
      if (confirm !== "y" && confirm !== "yes") {
        process.stdout.write("  Cancelled.\n\n");
        return;
      }
    } finally {
      rl.close();
    }
  }

  let creds = loadCredentials(args.endpoint);
  if (!creds && !args.device && isBrowserEnvironment()) {
    try {
      creds = await authenticateViaBrowser({
        endpoint: args.endpoint,
        onPrompt: ({ authUrl }) => {
          process.stdout.write(`\n  Opening GitHub sign-in in your browser (one click — no code needed)...\n`);
          process.stdout.write(`    If it did not open, visit: ${authUrl}\n`);
          process.stdout.write(`  Waiting for browser approval...\n`);
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`\n  Browser sign-in unavailable (${msg}). Falling back to Device Flow.\n`);
    }
  }
  if (!creds) {
    creds = await authenticateViaDeviceFlow({
      endpoint: args.endpoint,
      onPrompt: ({ verificationUri, userCode }) => {
        process.stdout.write(`\n  Sign in with GitHub (Device Flow):\n`);
        process.stdout.write(`    1) Open : ${verificationUri}\n`);
        process.stdout.write(`    2) Code : ${userCode}\n`);
        process.stdout.write(`    3) Click "Authorize aifolio"\n\n`);
        process.stdout.write(`  Waiting for approval...\n`);
      },
    });
  }
  const result = await publishPortfolio(submission, payload, {
    endpoint: args.endpoint,
    token: creds.token,
  });
  process.stdout.write(`\n  Published self-reported portfolio!\n`);
  process.stdout.write(`    URL   : ${result.url}\n`);
  process.stdout.write(`    Badge : ![aifolio](${result.badgeUrl})\n`);
  process.stdout.write(`    OG    : ${result.ogUrl}\n`);
  if (result.superseded) {
    process.stdout.write(
      `    Note  : A newer publish (v${result.currentVersion ?? "newer"}) already superseded this revision (v${result.version ?? "?"}).\n`
    );
  }
  if (result.cachePending) {
    process.stdout.write(`    Note  : CDN cache withdrawal is pending; changes may take a few seconds.\n`);
  }
  process.stdout.write("\n");
}

async function scanAndBuild(args: CliArgs, startedAt: number, useCache: boolean) {
  const now = new Date(startedAt);
  const scanOpts = buildDefaultScanOptions(args.period, {
    cwd: process.cwd(),
    nowMs: startedAt,
    useCache,
  });
  const signals = await runAllAdapters(scanOpts);

  const windowStartIso = new Date(windowToStartMs(args.period, startedAt)).toISOString().slice(0, 10);
  const gitCrossCheck = args.withGit ? collectGitCrossCheck(process.cwd(), windowStartIso) : undefined;

  const submission = buildSubmissionFromSignals(signals, {
    window: args.period,
    showCost: args.showCost,
    gitCrossCheck,
    excludeTools: args.excludeTools,
    now,
    workspaceScope: {
      projectDirsScanned: scanOpts.projectDirs.length,
      projectDirsCapped: scanOpts.projectDirsCapped,
    },
  });
  if (submission.tools.length === 0) {
    throw new Error("All tools were excluded locally; nothing to aggregate.");
  }

  const payload = reduceSubmissionV2(submission);
  return { submission, payload, elapsedMs: Date.now() - startedAt };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (args.version) {
    process.stdout.write(`${CLI_VERSION}\n`);
    return;
  }
  if (args.clearCache) {
    const removed = clearScanCache();
    process.stdout.write(removed ? "Cleared local scan cache.\n" : "No local scan cache found.\n");
    return;
  }
  if (args.logout) {
    const res = await revokeAndClearCredentials(args.endpoint);
    if (!res.localRemoved) {
      process.stdout.write("No saved credentials found.\n");
    } else if (res.remoteRevoked) {
      process.stdout.write("Revoked remote CLI token and removed local credentials.\n");
    } else {
      process.stdout.write(
        "Removed local credentials (remote revocation unreachable; use 'Revoke all CLI tokens' in dashboard if needed).\n"
      );
    }
    return;
  }

  // Fail fast BEFORE scanning or touching network when non-interactive publish lacks --yes!
  if (args.publish && !args.yes && !process.stdin.isTTY) {
    throw new Error("Non-interactive publish requires --yes to explicitly confirm upload consent.");
  }

  // Always perform a fresh uncached scan on --publish so uploaded scores cannot come from stale cache entries.
  const initialUseCache = !args.noCache && !args.publish;
  const { submission, payload, elapsedMs } = await scanAndBuild(args, Date.now(), initialUseCache);

  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  process.stdout.write(formatTerminalSummary(payload, elapsedMs));

  if (args.publish) {
    await runPublish(submission, payload, args);
    if (args.local) {
      const saved = saveLocalArtifacts(args.outDir, payload, args.lang);
      process.stdout.write(`  Also saved local copy: ${saved.htmlPath}\n\n`);
    }
    return;
  }

  if (args.local || !process.stdin.isTTY) {
    const saved = saveLocalArtifacts(args.outDir, payload, args.lang);
    process.stdout.write(`  Saved local portfolio:\n`);
    process.stdout.write(`    HTML : ${saved.htmlPath}\n`);
    process.stdout.write(`    Badge: ${saved.badgePath}\n`);
    process.stdout.write(`    JSON : ${saved.jsonPath}\n\n`);
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (
      await rl.question(`  [u] Publish to ${args.endpoint}  [l] Save local HTML & SVG  [p] Inspect JSON  [q] Quit > `)
    )
      .trim()
      .toLowerCase();
    if (answer === "u") {
      let uploadSub = submission;
      let uploadPayload = payload;
      if (initialUseCache) {
        const fresh = await scanAndBuild(args, Date.now(), false);
        uploadSub = fresh.submission;
        uploadPayload = fresh.payload;
        if (fresh.payload.contentDigest !== payload.contentDigest) {
          process.stdout.write("\n  Refreshed summary from a fresh uncached scan before upload:\n");
          process.stdout.write(formatTerminalSummary(fresh.payload, fresh.elapsedMs));
        }
      }
      await runPublish(uploadSub, uploadPayload, args);
    } else if (answer === "p") {
      process.stdout.write(`\n${JSON.stringify(payload, null, 2)}\n`);
    } else if (answer === "l" || answer === "") {
      const saved = saveLocalArtifacts(args.outDir, payload, args.lang);
      process.stdout.write(`\n  Saved:\n    ${saved.htmlPath}\n    ${saved.badgePath}\n    ${saved.jsonPath}\n\n`);
    }
  } finally {
    rl.close();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`aifolio error: ${message}\n`);
  process.exitCode = 1;
});
