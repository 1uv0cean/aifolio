import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { buildDefaultScanOptions, runAllAdapters, windowToCutoffMs } from "./adapters/index.js";
import { collectGitCrossCheck } from "./git-signal.js";
import {
  authenticateViaDeviceFlow,
  clearCredentials,
  DEFAULT_ENDPOINT,
  loadCredentials,
  normalizeEndpoint,
  publishPortfolio,
} from "./publish.js";
import { renderBadgeSvg } from "./render/badge.js";
import { renderPortfolioHtml } from "./render/html.js";
import { CLI_VERSION, LangOptionSchema, WindowOptionSchema, type LangOption, type WindowOption } from "./schema.js";
import { computePortfolio } from "./scoring.js";
import { formatTerminalSummary } from "./terminal.js";

interface CliArgs {
  local: boolean;
  publish: boolean;
  logout: boolean;
  endpoint: string;
  json: boolean;
  outDir: string;
  period: WindowOption;
  lang: LangOption;
  withGit: boolean;
  showCost: boolean;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    local: false,
    publish: false,
    logout: false,
    endpoint: DEFAULT_ENDPOINT,
    json: false,
    outDir: path.resolve(process.cwd(), "aifolio-output"),
    period: "180d",
    lang: "en",
    withGit: false,
    showCost: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--local") args.local = true;
    else if (a === "--publish") args.publish = true;
    else if (a === "--logout") args.logout = true;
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
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }

  return args;
}

function printHelp(): void {
  process.stdout.write(`
aifolio v${CLI_VERSION} — Evidence-first AI engineering capability portfolio CLI

Usage:
  aifolio [options]

Options:
  --publish              Sign in via GitHub Device Flow and publish to hyerok.com/aifolio
  --endpoint <url>       Override publish server (default: ${DEFAULT_ENDPOINT})
  --logout               Remove saved local publish credentials
  --local                Save offline aifolio.html, aifolio-badge.svg, and aifolio.json
  --out <dir>            Output directory (default: ./aifolio-output)
  --json                 Print anonymized JSON payload only to stdout
  --period <window>      90d | 180d | 365d | all (default: 180d)
  --lang <en|ko>         Initial display language in HTML (default: en)
  --with-git             Include local git commit & test-file ratio metadata (no names)
  --show-cost            Include coarse total token bucket (hidden by default)
  -v, --version          Print version
  -h, --help             Show help
`);
}

function saveLocalArtifacts(
  outDir: string,
  payload: ReturnType<typeof computePortfolio>,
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

async function runPublish(
  payload: ReturnType<typeof computePortfolio>,
  endpoint: string
): Promise<void> {
  let creds = loadCredentials(endpoint);
  if (!creds) {
    creds = await authenticateViaDeviceFlow({
      endpoint,
      onPrompt: ({ verificationUri, userCode }) => {
        process.stdout.write(`\n  Sign in with GitHub:\n`);
        process.stdout.write(`    Open : ${verificationUri}\n`);
        process.stdout.write(`    Code : ${userCode}\n\n`);
        process.stdout.write(`  Waiting for approval...\n`);
      },
    });
  }
  const result = await publishPortfolio(payload, { endpoint, token: creds.token });
  process.stdout.write(`\n  Published successfully!\n`);
  process.stdout.write(`    URL   : ${result.url}\n`);
  process.stdout.write(`    Badge : ![aifolio](${result.badgeUrl})\n`);
  process.stdout.write(`    OG    : ${result.ogUrl}\n\n`);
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
  if (args.logout) {
    const removed = clearCredentials();
    process.stdout.write(removed ? "Removed saved aifolio credentials.\n" : "No saved credentials found.\n");
    return;
  }

  const startedAt = Date.now();
  const scanOpts = buildDefaultScanOptions(args.period, { cwd: process.cwd() });
  const signals = await runAllAdapters(scanOpts);

  const cutoffMs = windowToCutoffMs(args.period);
  const cutoffIso = cutoffMs > 0 ? new Date(cutoffMs).toISOString().slice(0, 10) : undefined;
  const gitCrossCheck = args.withGit ? collectGitCrossCheck(process.cwd(), cutoffIso) : undefined;

  const payload = computePortfolio(signals, {
    window: args.period,
    showCost: args.showCost,
    gitCrossCheck,
  });
  const elapsedMs = Date.now() - startedAt;

  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  process.stdout.write(formatTerminalSummary(payload, elapsedMs));

  if (args.publish) {
    await runPublish(payload, args.endpoint);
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
      await rl.question("  [u] Publish to hyerok.com/aifolio  [l] Save local HTML & SVG  [p] Inspect JSON  [q] Quit > ")
    )
      .trim()
      .toLowerCase();
    if (answer === "u") {
      await runPublish(payload, args.endpoint);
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
