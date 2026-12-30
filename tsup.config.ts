import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { cli: "src/cli.ts" },
    format: ["esm"],
    target: "node18",
    platform: "node",
    clean: true,
    dts: false,
    sourcemap: false,
    splitting: false,
    external: ["sql.js", "node:sqlite"],
    banner: {
      js: "#!/usr/bin/env node",
    },
  },
  {
    entry: { index: "src/index.ts" },
    format: ["esm"],
    target: "node18",
    platform: "node",
    clean: false,
    dts: true,
    sourcemap: false,
    splitting: false,
    external: ["sql.js", "node:sqlite"],
  },
]);
