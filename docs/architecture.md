# Architecture

How Magic is built, as it is now. What it should become is in [the brief](brief.md); what's next is in
[the plan](implementation-plan.md). The host, core, runtime, SDK and CLI talk through the
contracts in `core/contracts.ts`, described under [Processes and contracts](#processes-and-contracts).

## Desktop shell

The host is [Electrobun](https://electrobun.dev) 2.x: a Bun main process on the system webview
(WKWebView), with a tray, an updater fed from static files (GitHub Releases) and ad-hoc or Developer ID
signing. Its SDK and build tools come through Hutch (`hutch electrobun build`), not npm, so the Electrobun project
lives in `host/app/`, which `tsc` skips; host logic that can run without Electrobun sits beside it in
`host/` and is tested on Linux. Chosen over Swift +
Sparkle to keep one language, after a spike on a macOS runner (`docs/archive/history/m1.md`).

Electrobun can't register a custom URL scheme that answers dynamically, so apps are not `app://` origins.
The core serves each app on a loopback port of its own (`http://127.0.0.1:<port>/`), which makes each app
its own origin, and each app window gets its own storage partition (a `BrowserWindow` holding one
`BrowserView` with `partition: "persist:<name>"`).

Builds are ad-hoc signed until there is an Apple Developer ID (Q3). Current macOS calls a downloaded
ad-hoc build "damaged" and offers no Open Anyway, so the install guide has a Terminal step that removes the
quarantine flag. Updates the app downloads itself carry no quarantine flag and need nothing.

`getFrame()` and move/resize events report a window's outer frame, but a new `BrowserWindow` takes its
height as content height; the host measures the title bar once per session and subtracts it, so windows
reopen where they were left (`host/placement.ts`). The updater, app menu, menu bar menu and launcher
footer all render one model of the update state (`host/update-state.ts`).

## Processes and contracts

The types and constants are in `core/contracts.ts`; this section is why they look the way they do.

```text
 agent ──stdio MCP──► magic mcp ──Unix socket + token──► core (Bun) ◄──stdin/stdout JSON lines── host (Electrobun)
                                                          │  one loopback port per app             │
                                                          └──── http + /__magic/ws ──── app window ◄┘
```

- **Host ↔ core.** The host spawns `bun core/main.ts` and they exchange one JSON object per line on the
  core's stdin/stdout (the core logs to stderr). The host asks (`apps.list`, `window.frame`, `shutdown`);
  the core tells it to `window.open`, `window.close`, and that `apps.changed`. Anything that spawns the
  core can play the host, which is how tests run without Electrobun.
- **Apps on disk.** `~/Magic/apps/<name>/` (`MAGIC_APPS_DIR`) holds `app.json` (name, title, entry,
  initial window size: nothing machine-local) and the source; it is a git repo, and every write or revert
  is one commit. Git is isomorphic-git, so a clean Mac needs no Xcode tools. Machine-local state (each
  app's port and window frame) is the core's `registry.json`, which follows the apps dir (an app copied
  in is picked up at the next start; one deleted is dropped), in the data dir (`MAGIC_DATA_DIR`, default
  `~/Library/Application Support/Magic`), next to the bridge's socket and token.
- **Serving.** Each app has a port from 41000–41999, kept in the registry so its origin, and the storage
  that hangs off it, stay the same. A port serves `/` (an `index.html` the core generates: import map,
  runtime, entry module), the app's files (TS/TSX/JSX transpiled per request by `Bun.Transpiler`;
  extensionless imports resolved), `/lib/` (the built SDK, Preact, signals and runtime, from
  `MAGIC_LIB_DIR`, built by `sdk/build.ts` with one shared Preact) and `/__magic/ws`. App paths can't
  escape the app, start with a dot or use the reserved `lib/` and `__magic/` prefixes. Ports are bound
  to 127.0.0.1 only; the WebSocket refuses any `Origin` but the app's own, so one app can't drive another's
  runtime.
- **Runtime ↔ core.** The runtime (injected first by `index.html`) opens `/__magic/ws`, says `hello`,
  forwards console output and errors (load, window, promise, render), says `ready` once the first render
  settles, and answers `snapshot` requests with accessibility text (`a11y-text-v1`, at most 4000 chars).
  On `reload` it reloads the page as `/?rev=<rev>`. It gives the SDK `globalThis.__magic` (`RuntimeGlobal`: render-error reporting and local UI state). Local UI state lives in the partition's
  `localStorage`, so it survives reloads and relaunches.
- **Agent ↔ core.** `magic mcp` is a stdio MCP server that only pipes: it connects to `core.sock`, sends
  the token from `core.token` (mode 0600), then passes MCP's JSON-RPC through unchanged. If the socket is
  down it starts Magic (`open -b dev.magic.app`, or `MAGIC_LAUNCH`) and retries for 20 s. The core runs
  the MCP server: eight tools (`app_list`, `app_create`, `app_read`, `app_write`, `app_snapshot`,
  `app_logs`, `app_open`, `app_revert`) and the `magic://sdk` resource (`sdk/REFERENCE.md`, copied into the lib dir). At connect it sends instructions (`MCP_SERVER.instructions`) saying that apps the user asks for are built
  in Magic, not as the client's own web page. The server (`core/mcp/`) only validates input and
  renders results as text; the work is `CoreOps`, implemented in `core/ops.ts`, and expected failures are
  `ToolError`s, returned to the agent as tool errors.
- **One call per iteration.** `app_write` checks paths, applies patches (each `old` must match once) and
  transpiles everything before saving anything; a failure saves nothing. Then it commits, tells the
  window to reload, waits up to 8 s for `ready`, and returns the rev, the page's errors and a snapshot.
  If no window shows the app it returns `open: false` without a snapshot rather than opening one.
- **Not yet.** No permissions or CSP (M3): an app page can still `fetch` another app's port, and any local
  process can reach the ports. Apps have nothing privileged to reach yet.

## Toolchain

One toolchain, Bun, with a single `package.json` at the root. Dependencies: Preact and `@preact/signals` (the app UI stack, Q4), isomorphic-git (app history), the MCP SDK and zod (the MCP server), Playwright (integration tests), happy-dom (DOM unit tests). TypeScript runs directly, without a build
step. Biome lints and formats code (`.ts`, `.tsx`, `.js`, `.json`; not Markdown), `tsc --noEmit` checks
types, `bun test` runs tests. The Bun version is pinned in `package.json` (`packageManager`), and CI reads
it from there.

## Layout

| Path | Holds |
|---|---|
| `host/` `core/` `runtime/` `sdk/` `cli/` | Product code. Each has a README saying what is there; `core/contracts.ts` holds the contracts between them. |
| `tests/integration/` | The agent loop end to end: a real core, `magic mcp` and Playwright windows. |
| `packaging/homebrew/` | The Homebrew cask the release fills in and pushes to the tap. |
| `examples/` `fixtures/` `evals/` | Reference apps, fake servers and devices, eval prompts. |
| `docs/` | Brief, plan, open questions, scenarios, this file, `testing.md`, `features.md`, `guide/`, `archive/`. |
| `website/` | The site generator (`build.ts`), its page template and assets. |
| `tools/` | Quiet runner (`qrun.ts`), docs checks (`docs-check.ts`), subagent prompt builder (`task-prompt.ts`). |
| `.claude/` | Skills, the SessionStart hook (`bun install` in cloud sessions) and settings. |
| `.github/workflows/` | CI, Pages, Release and the macOS host check. |

## Website

`bun run site` writes `site/` from the repo's Markdown: `README.md` is the landing page,
`docs/features.md` the feature list, and each `docs/guide/<feature>.md` a guide page (files starting with
`_` are skipped). Links between published pages are rewritten to their HTML; links to any other repo file
go to it on GitHub. Markdown is rendered by Bun's built-in `Bun.markdown`. The header's download button
points at `releases/latest`, which skips prereleases.

## Workflows

| Workflow | Runs on | Does |
|---|---|---|
| `ci.yml` | PRs, pushes to `main` | `bun run check-q` on Ubuntu with Playwright WebKit for the integration tests (`MAGIC_IT_BROWSER=webkit`); Bun's and Playwright's caches keyed on `bun.lock`. Logs uploaded on failure. |
| `host-mac.yml` | PRs that touch `host/`, or by hand | Builds the app as 0.0.1 and 0.0.2 on macOS, installs 0.0.1 with a seeded app and checks the core, launcher, an app window and its runtime, window frames across two reopens, `magic mcp` and the `.mcpb` launcher against the installed app, and the update to 0.0.2 from a local feed laid out like `latest/download`. It prints the host's reports to the job log (artifacts can't be read from every session). The only check of the Electrobun code. |
| `pages.yml` | pushes to `main` | Builds the site and deploys it to GitHub Pages. |
| `release.yml` | a published release | Publishing a release in GitHub's UI (tag `vX.Y.Z`) builds that tag on macOS (stable channel, ad-hoc signed) and attaches `Magic.dmg` plus every updater artifact under flat names (not Electrobun's own dmg), which `latest/download` serves as the update feed. It fills the Homebrew cask (`packaging/homebrew/`) and pushes it to the tap `can3p/homebrew-magic` when the `HOMEBREW_TAP_TOKEN` secret is set and appends install steps to the release notes. No per-merge canary: the free plan's macOS minutes don't cover it (Q9). |

A release's version is its tag; the repo holds no version or changelog: the tags and releases are the record.

Repository setting these rely on: Pages source set to "GitHub Actions".
