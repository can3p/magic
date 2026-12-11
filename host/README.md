# host

The native shell: per-app windows, launcher, menu bar, updater. Electrobun 2 on the system webview.

- `core-client.ts`: spawns the core, speaks the host↔core line protocol, restarts the core once, shuts it down.
- `frame-tracker.ts`: debounces window moves into one `window.frame` request per burst.
- `placement.ts`: saved frame if visible on a screen, else app.json size centered and cascaded.
- `update-state.ts`: the updater as the user sees it (phases, the lines every surface shows, notifications).
- `menu.ts`: the menu bar menu and the application menu, from the app list and the update state.
- `stubs.ts`: the Spotlight stubs, `~/Applications/Magic Apps/<Title>.app` (`MAGIC_STUBS_DIR` moves them), one per
  app with `pins.spotlight` (a full application bundle: complete Info.plist, PkgInfo, Magic's icon; on macOS
  ad-hoc signed and registered with `lsregister`, unregistered on removal): created, renamed on a title change, removed when unpinned or deleted. Each runs
  `magic open <name>` with the Bun and `cli/magic.js` inside Magic.app.
- `hotkeys.ts`: parses `pins.hotkey` and keeps one global shortcut per app registered (Electrobun's
  `GlobalShortcut`); pressing it opens the app.
- `delete.ts`: the native confirm for core `confirm` events (answered with `confirm.answer`), Delete in the
  launcher and menu bar (confirm naming the app, then `app.delete`), and cleanup on `app.deleted`.
- `grant-sheet.ts`: the grant sheet for core `grant.request` events: the model ("<App title> wants to…", one
  row per item), its frame (over the app's window, or centered on screen), choices → `grant.answer` (Touch ID
  for each sensitive item allowed; only helper exit 0 allows, any other result leaves the item pending), one sheet per app (a newer request replaces it
  unanswered), closing without Done → an answer with no decisions. The page is `app/src/sheet/index.html`,
  served on a loopback-and-token server like the launcher.
- `touch-id.ts` and `auth/main.swift`: the Touch ID helper (`LAContext`, `.deviceOwnerAuthentication`; exit 0
  ok, 1 failed, cancelled or timed out, 2 unavailable). `bun run auth` in `app/` compiles it with `swiftc`
  (macOS) and signs it ad hoc into `app/bundle/auth/magic-auth`; the build copies it into Magic.app as
  `Contents/Resources/app/auth/magic-auth`. Missing helper: unavailable. The helper prints its verdict
  (`magic-auth: <code>`) on stdout before exiting; the host takes that line, and kills a helper that outlives
  its own timeout (failed).
- `permissions.ts`: the Apps × Grants window ("Permissions…" in the menu bar menu, the application menu and the
  launcher footer): rows from core `grants.list` (text, state, Touch ID mark) and each app's `audit.list`
  (limit 100); Allow asks Touch ID first for every item (only exit 0 sends `grant.set allowed, touchId`),
  Revoke (`denied`) and Forget (`pending`) never ask. The page is `app/src/permissions/index.html` on a
  loopback-and-token server and long-polls the host, which re-reads `grants.list` once per burst of core `grants.changed`/`apps.changed` events. The
  launcher shows "needs permission" (from `AppSummary.grants.pending`) and a click opens the window at that app.
- `notify.ts`: core `notify` events as native notifications ("<App title>: <title>", body as given) through
  Electrobun's `Utils.showNotification`; a click on one opens its app.
- `navigation.ts`: an app's BrowserView may navigate only within its own origin (Electrobun navigation rules
  and `will-navigate`); popups open nothing. Core `open.url` opens http(s) URLs in the default browser.
- `local-route.ts`: the guard of the host's loopback pages (launcher, grant sheet, Permissions, onboarding): the
  server's random token as the first path segment, and no request from another origin (`Origin`,
  `Sec-Fetch-Site`), so an app's page can't answer a sheet or change a grant.
- `ci-hooks.ts`: `hostPaths` (core, CLI, lib and helper paths from the bundle's own location; the env overrides
  `MAGIC_RESOURCES`, `MAGIC_CORE_ENTRY`, `MAGIC_CLI_ENTRY`, `MAGIC_LIB_DIR` and `MAGIC_AUTH_HELPER` count only in
  CI builds), the gate of the CI-only `report-cmd` hook (MAGIC_HOST_REPORT=1 and `ci-hooks.flag`, which only
  builds with MAGIC_CI_HOOKS=1 contain) and its `grant` command; also `permissions`, `revoke` and `notify` lines in `index.ts`.
- `onboarding/`: the "Connect an agent" window (first launch and tray): installs the `.mcpb` into Claude Desktop,
  copies the `claude mcp add` line (built by `cli/install.ts`). `bun run bundle` also bundles `cli/magic.ts` into
  the app's resources as `cli/magic.js`, next to the core.
- `hardening.ts`: the main-frame preload (core's `HARDEN_SCRIPT`, which removes WebRTC and hooks frame
  creation; the core also puts it first in every HTML page an app port serves), and `coreEnv`: release builds spawn the core without `MAGIC_*`, `BUN_*` and `NODE_OPTIONS`, from a
  working dir inside the bundle.
- `app/`: the Electrobun project (`src/bun/index.ts` is the main process, `src/launcher/` the launcher view).
  `tsc` skips it; build it on macOS with `bun run bundle` then `hutch electrobun build --env=stable`.
  Env: `MAGIC_VERSION`, `MAGIC_FEED` (update feed, default GitHub Releases `latest/download`),
  `MAGIC_HOST_REPORT=1` (CI builds only, with `ci-hooks.flag`: writes `host-report.json` to the data dir,
  self-tests and takes `open`/`close`/`hotkey`/`delete`/`grant`/`permissions`/`revoke`/`notify` lines from `report-cmd` in the data dir; CI only).

`.github/workflows/host-mac.yml` builds 0.0.1 and 0.0.2, installs 0.0.1 and checks the whole path
including the update, and the grant sheet (cancel, allow and deny), the navigation lock and the Touch ID
helper's exit code without a user, then the Permissions window (rows before and after a revoke) and a notify
event's native notification call. The ones the Linux tests cannot cover are listed in the workflow report.
