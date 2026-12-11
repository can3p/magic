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
`BrowserView` with `partition: "persist:<id>"`, where `id` is the app's registry id).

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
  app's id, port, window frame and pins) is the core's `registry.json`, which follows the apps dir (an app copied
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
  It loads shadows and swaps in place ([The live loop](#the-live-loop)), runs `app_eval` code, and on `reload` reloads the page as `/?v=<rev>`. It gives the SDK `globalThis.__magic` (`RuntimeGlobal`: render-error reporting, local UI state, the user-data transport, whether this is a shadow, and swap disposal). Local UI state lives in the partition's
  `localStorage`, so it survives reloads and relaunches.
- **Agent ↔ core.** `magic mcp` is a stdio MCP server that only pipes: it connects to `core.sock`, sends
  the token from `core.token` (mode 0600), then passes MCP's JSON-RPC through unchanged. If the socket is
  down it starts Magic (`open -b dev.magic.app`, or `MAGIC_LAUNCH`) and retries for 20 s. The core runs
  the MCP server: eleven tools (`app_list`, `app_create`, `app_read`, `app_write`, `app_snapshot`,
  `app_logs`, `app_open`, `app_revert`, `app_history`, `app_eval`, `app_delete`) and the `magic://sdk` resource (`sdk/REFERENCE.md`, copied into the lib dir). At connect it sends instructions (`MCP_SERVER.instructions`) saying that apps the user asks for are built
  in Magic, not as the client's own web page. The server (`core/mcp/`) only validates input and
  renders results as text; the work is `CoreOps`, implemented in `core/ops.ts`, and expected failures are
  `ToolError`s, returned to the agent as tool errors.
- **One call per iteration.** See [The live loop](#the-live-loop). If no window shows the app, a write
  is committed after its static checks and returns `verified: false` without a snapshot, rather than
  opening a window.
- **Not yet.** No permissions or CSP (M3): an app page can still `fetch` another app's port, and any local
  process can reach the ports. Apps have nothing privileged to reach yet.

## The live loop

`app_write` and `app_revert` change a running app without losing its state, and never replace a working
version with a broken one. Writes to one app are serialized.

1. **Static checks.** Paths, patches (each `old` must match once), transpile of every TS/TSX/JSX file,
   base64 only under `data/` and within the size limits, and the datasets the write touches
   (`core/datasets.ts`). A failure returns `saved: false` and changes nothing.
2. **Candidate.** The files are written to the working tree, not committed, under a candidate id
   (`c<n>`).
3. **Shadow.** If a runtime is connected, the core sends `try { v, entry, checks }`. The live page's
   runtime adds a hidden same-origin iframe at `/?v=<candidate>&shadow=1`. The shadow's runtime opens no
   WebSocket: its `store()` state and user data are in-memory copies of the parent's, so nothing it does
   is saved. It loads, waits for its first render, runs `checks.ts` (2 s per check, 5 s in all), takes a
   snapshot and the parent answers `attempt { ok, errors, checks, snapshot }`, then removes the iframe.
4. **Decide.** `ok` → commit (one commit per write), then step 5. Not ok, no answer within 10 s, or the
   window closed meanwhile → restore the working tree to `HEAD`, commit nothing, log the attempt, and
   return `saved: false` with the errors and check results. With no runtime connected: commit after
   step 1, `verified: false`.
5. **Swap.** The core sends `swap { rev, entry }` (or `reload` when `app.json` changed). The runtime
   calls what the SDK registered with `onDispose` (unmounting the root), clears timers and listeners that
   the app's modules started, imports `/<entry>?v=<rev>` (which calls `render` again), restores scroll
   and focus, and answers `swapped`. If that fails it reloads as `/?v=<rev>`. The result carries the
   live page's errors and snapshot.

Module URLs carry the version (`?v=`), and the core rewrites relative imports in what it serves to
carry the importer's `v`, so a new `v` evaluates the app's modules afresh while `/lib/` stays one
instance. What survives a swap: `store()` values, user data, scroll and focus, and what is typed into
fields (`runtime/drafts.ts`: recorded before the swap, keyed by role, label and index, and put back with input
events so the app's state takes them; never password or file inputs, never a field the user edited meanwhile).
Other component `useState` and module-level signals start over. `app_revert` writes an earlier rev's tree and goes through the same
steps; it never touches user data. `app_history` lists commits; failed attempts are only in `app_logs`.

## App data

| Kind | API | Where | Travels with the app |
|---|---|---|---|
| Local UI state | `store(key, initial)` | the partition's `localStorage` | no, never shared |
| User data | `collection(name)` | `<dataDir>/apps/<id>/user.db` (core) | not in git; with "for me" exports (M4) |
| Bundled datasets | `data/<name>/dataset.json` + one file | the app's repo | yes |

- **User data** is JSON documents with stable ids in named collections, written only with `put` and
  `delete` ops (`DataOp`). The core (`core/userdata.ts`, bun:sqlite) validates them, applies a batch in
  one transaction and appends each change to a feed with a seq that never repeats. Runtimes ask for the
  feed after their `since` (`data.sync`), get `data.feed` or a full `data.snapshot`, write with
  `data.write` (answered `data.ack`/`data.reject`), and see every change pushed to every runtime of the
  app. This is the seam later sync and sharing build on: no arbitrary SQL writes.
- **Reads are SQL in the page.** The SDK runs SQLite compiled to WebAssembly (sql.js, served from
  `/lib/`): each dataset is a table named after it, each collection a table (`id`, `doc` JSON) mirrored
  from the feed. App SQL never runs in the core.
- **Datasets** have a stable id column. A collection declared `of` a dataset keys its documents by that
  id; when a new dataset version drops an id, its documents are kept and listed as orphans.

## App ids and deleting an app

The registry gives each app a random 16-hex `id` when it is added; apps registered before ids existed
keep their name. The partition and the user data are keyed by id, so an app created later under a
deleted app's name starts empty.

An app is deleted from the launcher or menu bar (the host confirms, then calls `app.delete`) or by an
agent with `app_delete`: the core sends the host a `confirm` event, and only `confirm.answer { ok: true }`
within 60 s deletes it (no host, no answer, or no → `deleted: false`). Deleting waits for the app's
pending operations, closes its window, stops its port, forgets its runtime state, drops it from the
registry, and moves its folder and user data into `<trashDir>/<name> (Magic app, deleted <date>)/`
(`app/`, `data/`; `MAGIC_TRASH_DIR`, default `~/.Trash`). Then it emits `app.deleted` (the host removes
the stub and hotkey and clears the partition's storage where Electrobun allows) and `apps.changed`. An
app folder removed by hand is dropped at the next start, and its user data goes to the trash the same
way.

## Launching

Each app with `pins.spotlight` (the default) has a stub app, `~/Applications/Magic Apps/<Title>.app`,
whose executable runs `magic open <name>` with the Bun inside `Magic.app`. Spotlight lists a bundle as an
application only once LaunchServices has registered it, so a stub has a complete `Info.plist` and
`PkgInfo`, Magic's icon when the build has one, an ad-hoc signature (`codesign -s -`), and is registered
with `lsregister -f` (unregistered with `-u` before a rename or removal); its `CFBundleVersion` goes up on
every rewrite. It can be dragged to the Dock. The host writes the stubs at start and on `apps.changed`, and removes them on
`app.deleted`. `pins.hotkey` is a global shortcut the host registers. Pins are machine-local, in the
registry, changed with `app.pin`.

## Toolchain

One toolchain, Bun, with a single `package.json` at the root. Dependencies: Preact and `@preact/signals` (the app UI stack, Q4), sql.js (SQLite in the page), isomorphic-git (app history), the MCP SDK and zod (the MCP server), Playwright (integration tests), happy-dom (DOM unit tests). TypeScript runs directly, without a build
step. Biome lints and formats code (`.ts`, `.tsx`, `.js`, `.json`; not Markdown), `tsc --noEmit` checks
types, `bun test` runs tests. The Bun version is pinned in `package.json` (`packageManager`), and CI reads
it from there.

## Layout

| Path | Holds |
|---|---|
| `host/` `core/` `runtime/` `sdk/` `cli/` | Product code. Each has a README saying what is there; `core/contracts.ts` holds the contracts between them. |
| `tests/integration/` | The agent loop end to end: a real core, `magic mcp` and Playwright windows. |
| `packaging/homebrew/` | The Homebrew cask the release fills in and pushes to the tap. |
| `examples/` `fixtures/` | Reference apps; fake servers, devices and datasets. |
| `evals/` | The eval harness (`bun run eval`): prompts run by an agent (Claude Code by default) against a real core, each checked and recorded. |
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
