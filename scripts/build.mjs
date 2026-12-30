import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import esbuild from "esbuild";

const root = process.cwd();
const distDir = path.join(root, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src", "cli.ts")],
  outfile: path.join(distDir, "cli.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite", "sql.js", "zod"],
  banner: {
    js: "#!/usr/bin/env node",
  },
  sourcemap: false,
  minify: false,
});

await esbuild.build({
  entryPoints: [path.join(root, "src", "index.ts")],
  outfile: path.join(distDir, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite", "sql.js", "zod"],
  sourcemap: false,
  minify: false,
});

await esbuild.build({
  entryPoints: [path.join(root, "src", "adapters", "claude-worker.ts")],
  outfile: path.join(distDir, "claude-worker.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite", "sql.js"],
  sourcemap: false,
  minify: false,
});

const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
});

try {
  fs.chmodSync(path.join(distDir, "cli.js"), 0o755);
} catch {
  // Ignore on filesystems without POSIX mode.
}
