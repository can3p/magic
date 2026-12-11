# host

The native shell: per-app windows, launcher, menu bar, updater. Electrobun 2 on the system webview.

- `core-client.ts`: spawns the core, speaks the host↔core line protocol, restarts the core once, shuts it down.
- `frame-tracker.ts`: debounces window moves into one `window.frame` request per burst.
- `placement.ts`: saved frame if visible on a screen, else app.json size centered and cascaded.
- `update-state.ts`: the updater as the user sees it (phases, the lines every surface shows, notifications).
- `menu.ts`: the menu bar menu and the application menu, from the app list and the update state.
- `onboarding/`: the "Connect an agent" window (first launch and tray): installs the `.mcpb` into Claude Desktop,
  copies the `claude mcp add` line (built by `cli/install.ts`). `bun run bundle` also bundles `cli/magic.ts` into
  the app's resources as `cli/magic.js`, next to the core.
- `app/`: the Electrobun project (`src/bun/index.ts` is the main process, `src/launcher/` the launcher view).
  `tsc` skips it; build it on macOS with `bun run bundle` then `hutch electrobun build --env=stable`.
  Env: `MAGIC_VERSION`, `MAGIC_FEED` (update feed, default GitHub Releases `latest/download`),
  `MAGIC_HOST_REPORT=1` (writes `host-report.json` to the data dir and self-tests; used by CI only).

`.github/workflows/host-mac.yml` builds 0.0.1 and 0.0.2, installs 0.0.1 and checks the whole path
including the update. The ones the Linux tests cannot cover are listed in the workflow report.
