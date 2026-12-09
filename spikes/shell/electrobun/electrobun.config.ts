import type { ElectrobunConfig } from "electrobun";

// SPIKE_VERSION and SPIKE_FEED are set by .github/workflows/spike-shell.yml: it builds 0.0.1 and 0.0.2 and
// serves the 0.0.2 artifacts on localhost as the update feed.
export default {
  app: {
    name: "MagicSpike",
    identifier: "dev.magic.spike",
    version: process.env.SPIKE_VERSION ?? "0.0.1",
  },
  runtime: { exitOnLastWindowClosed: false },
  release: { baseUrl: process.env.SPIKE_FEED ?? "http://localhost:8765" },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/index.ts" },
    copy: { "src/mainview/index.html": "views/mainview/index.html" },
    mac: { bundleCEF: false },
    linux: { bundleCEF: false },
    win: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
