# S0 — Desktop shell spike (Q1)

Checks Electrobun 2.0.8 against the Q1 criteria in `docs/open-questions.md`, on a GitHub macOS runner
(`.github/workflows/spike-shell.yml`): a canary build 0.0.1 runs a series of checks, records each in
`~/magic-spike/report-<version>.json`, and tries to update itself to 0.0.2 from a feed on localhost.
Deleted when M1 closes; the decision moves to `docs/architecture.md`.

## Results (run 2, 2026-12-09)

| Criterion | Result | Evidence |
|---|---|---|
| Window from a custom scheme | **Partly.** Only Electrobun's own file-backed `views://` (and `appdata://`). No API registers a scheme with dynamic responses. | `views://` window rendered |
| Dynamic content per app | **Yes, over loopback HTTP.** The core serves `http://127.0.0.1:<port>/` (and `localhost`); pages load and reach the server. `http://<app>.localhost` does not load (no request reaches the server), so no per-app subdomain origins. | server request log |
| Per-app data store | **Yes, via partitions.** A `BrowserView` with `partition: "persist:<app>"` got its own `localStorage` on the same origin; storage survives reloads; a second port is a separate origin too. `BrowserWindow` itself takes no `partition`, so an app window is a window hosting one partitioned `BrowserView`. | `n` counters |
| Tray / menu bar | **Yes.** `Tray` with title and menu shows in the menu bar. | screenshot |
| Window frame API | **Yes.** `getFrame`, `setFrame`, `setPosition`, `setSize`, `setAlwaysOnTop`, events. | method check |
| Native APIs | **Yes, via `bun:ffi`.** A CoreFoundation call works from the main process. Keychain and Touch ID would need Objective-C calls through FFI or a small Swift helper; not tried. | `CFAbsoluteTimeGetCurrent` |
| Signing | **Ad-hoc works** without a Developer ID (canary builds are ad-hoc, linker-signed). Developer ID signing and notarization are config plus `ELECTROBUN_*` secrets (Q3); not tried. | `codesign -dv` |
| Updater from GitHub Releases | **Assumed to work** (owner's call, 2026-12-09); to be proven by task E. **Not proven by the spike:** `checkForUpdate` finds 0.0.2 on the feed; `downloadUpdate` failed every time with `UpdatePreparationBusy` (another process held the channel's prepare lock). Run 2 started the self-extracting installer and the app from it, and the installer probably still held the lock. Run 3 (install, stop everything, start the installed app) could not get a macOS runner. The docs name GitHub Releases as a supported static host (flat `<channel>-<os>-<arch>-update.json` names). | report |

Other findings:

- Electrobun 2 ships its SDK and build tools through **Hutch** (`hutch electrobun build`), not npm. CI
  installs Hutch with a curl script. The npm `electrobun` package is only a bootstrap.
- A canary build's `.app` is a self-extracting installer: first launch installs into `~/Applications`.
- Build and update artifacts: `artifacts/` with `canary-macos-arm64-update.json`, a checksum sidecar,
  a `.tar.zst` bundle and, when the previous release is reachable, a delta patch.

## What this means for Magic

If Electrobun is chosen, the M1 shared design changes in one place: apps are served from the core over
`http://127.0.0.1:<fixed port>/<app>/`, each app window holding a `BrowserView` with `partition:
"persist:<app>"`, instead of `app://<app>/` origins. Isolation then rests on partitions and the core's
routing, not on origins: an app page could still `fetch` another app's URL on the same port, so the core
must check which app is asking (a per-window token), or give each app its own port.
