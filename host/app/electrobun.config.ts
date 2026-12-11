import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ElectrobunConfig } from "electrobun";
import { BUNDLE_ID } from "../../core/contracts.ts";

// MAGIC_VERSION and MAGIC_FEED are set by the release workflow and .github/workflows/host-mac.yml (which
// builds 0.0.1 and 0.0.2 and serves 0.0.2 locally as the update feed). The bundle/ directory is made by
// `bun run bundle` before the build. The Touch ID helper (host/auth/main.swift) is compiled by `bun run auth`
// (macOS only, swiftc) into bundle/auth/magic-auth; the app has it as auth/magic-auth beside the core.
export default {
  app: {
    name: "Magic",
    identifier: BUNDLE_ID,
    version: process.env.MAGIC_VERSION ?? "0.0.0-dev",
  },
  runtime: { exitOnLastWindowClosed: false },
  release: {
    baseUrl: process.env.MAGIC_FEED ?? "https://github.com/can3p/magic/releases/latest/download",
  },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/index.ts" },
    copy: {
      "bundle/core.js": "core/main.js",
      "bundle/cli/magic.js": "cli/magic.js",
      "bundle/lib": "lib",
      // Checked beside this file: the build may evaluate the config from another working directory.
      ...(existsSync(join(import.meta.dir ?? ".", "bundle/auth/magic-auth")) ||
      existsSync("bundle/auth/magic-auth")
        ? { "bundle/auth/magic-auth": "auth/magic-auth" }
        : {}),
      // The CI-only report-cmd hook exists only in builds made with MAGIC_CI_HOOKS=1 (host-mac.yml sets it,
      // release.yml never does): the host checks for this file.
      ...(process.env.MAGIC_CI_HOOKS === "1" ? { "ci-hooks.flag": "ci-hooks.flag" } : {}),
    },
    mac: { bundleCEF: false },
    linux: { bundleCEF: false },
    win: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
