import { execFileSync } from "node:child_process";
import type { GitCrossCheck } from "./schema.js";

const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|tests?|spec)(?:\/|$)|\.(?:test|spec)\.[a-z0-9]+$/i;

export function collectGitCrossCheck(cwd: string, cutoffDateIso?: string): GitCrossCheck | undefined {
  try {
    const args = ["log", "--no-merges", "--format=__COMMIT__%cs", "--numstat"];
    if (cutoffDateIso) {
      args.push(`--since=${cutoffDateIso}`);
    }
    const output = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 8 * 1024 * 1024,
      timeout: 5000,
    });

    const activeDays = new Set<string>();
    let commitCount = 0;
    let totalFiles = 0;
    let testFiles = 0;

    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("__COMMIT__")) {
        const date = line.slice("__COMMIT__".length).trim();
        commitCount += 1;
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          activeDays.add(date);
        }
        continue;
      }
      const parts = line.split("\t");
      if (parts.length >= 3) {
        totalFiles += 1;
        if (TEST_FILE_PATTERN.test(parts[2])) {
          testFiles += 1;
        }
      }
    }

    if (commitCount === 0) return undefined;

    return {
      enabled: true,
      commitCount,
      activeCommitDays: activeDays.size,
      testFileChangeRatio: totalFiles > 0 ? round3(testFiles / totalFiles) : 0,
    };
  } catch {
    return undefined;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
