import { execFileSync } from "node:child_process";
import type { GitCrossCheck } from "./schema.js";

const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|tests?|spec)(?:\/|$)|\.(?:test|spec)\.[a-z0-9]+$/i;

/**
 * Optional local repository metadata cross-check.
 * Explicitly scoped as current repository / ALL authors (never scored!).
 */
export function collectGitCrossCheck(cwd: string, cutoffDateIso?: string): GitCrossCheck | undefined {
  try {
    const args = ["log", "--no-merges", "--max-count=5000", "--format=__COMMIT__%cs", "--numstat"];
    if (cutoffDateIso && /^\d{4}-\d{2}-\d{2}$/.test(cutoffDateIso)) {
      args.push(`--since=${cutoffDateIso}`);
    }
    const output = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 4 * 1024 * 1024,
      timeout: 4000,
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
      scope: "current_repo_all_authors",
      commitCount,
      activeCommitDays: activeDays.size,
      testFileChangeRatio: totalFiles > 0 ? Math.round((testFiles / totalFiles) * 1000) / 1000 : 0,
      truncated: commitCount >= 5000,
    };
  } catch {
    return undefined;
  }
}
