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
  that hangs off it, stay the same. A port serves `/` (an `index.html` the core generates: hardening
  script, import map, runtime, entry module; every HTML page a port serves starts with `HARDEN_SCRIPT`), the app's files (TS/TSX/JSX transpiled per request by `Bun.Transpiler`;
  extensionless imports resolved), `/lib/` (the built SDK, Preact, signals and runtime, from
  `MAGIC_LIB_DIR`, built by `sdk/build.ts` with one shared Preact) and `/__magic/ws`. App paths can't
  escape the app, start with a dot or use the reserved `lib/` and `__magic/` prefixes. Ports are bound
  to 127.0.0.1 only and answer only their own `Host`; the WebSocket refuses any `Origin` but the app's own
  and needs the app's runtime key (an HMAC of a per-run secret and the port), which reaches the page only
  in the window URL's fragment: the runtime moves it to `sessionStorage` and the socket URL. So neither
  another app nor another local process (another user, a sandboxed app) can drive an app's runtime.
- **Runtime ↔ core.** The runtime (injected first by `index.html`) opens `/__magic/ws`, says `hello`,
  forwards console output and errors (load, window, promise, render), says `ready` once the first render
  settles, and answers `snapshot` requests with accessibility text (`a11y-text-v1`, at most 4000 chars).
  It loads shadows and swaps in place ([The live loop](#the-live-loop)), runs `app_eval` code, and on `reload` reloads the page as `/?v=<rev>`. It gives the SDK `globalThis.__magic` (`RuntimeGlobal`: render-error reporting, local UI state, the user-data transport, whether this is a shadow, and swap disposal). Local UI state lives in the partition's
  `localStorage`, so it survives reloads and relaunches.
- **Agent ↔ core.** `magic mcp` is a stdio MCP server that only pipes: it connects to `core.sock`, sends
  the token from `core.token` (mode 0600), then passes MCP's JSON-RPC through unchanged. If the socket is
  down it starts Magic (`open -b dev.magic.app`, or `MAGIC_LAUNCH`) and retries for 20 s. The core runs
  the MCP server: twelve tools (`app_list`, `app_create`, `app_read`, `app_write`, `app_snapshot`,
  `app_logs`, `app_open`, `app_revert`, `app_history`, `app_eval`, `app_delete`, `grant_request`) and the `magic://sdk` resource (`sdk/REFERENCE.md`, copied into the lib dir). At connect it sends instructions (`MCP_SERVER.instructions`) saying that apps the user asks for are built
  in Magic, not as the client's own web page. The server (`core/mcp/`) only validates input and
  renders results as text; the work is `CoreOps`, implemented in `core/ops.ts`, and expected failures are
  `ToolError`s, returned to the agent as tool errors.
- **One call per iteration.** See [The live loop](#the-live-loop). If no window shows the app, a write
  is committed after its static checks and returns `verified: false` without a snapshot, rather than
  opening a window.
- **Isolation.** Every response from an app's port carries the CSP from `cspFor(port)`: scripts, styles
  and frames only from the app's own origin, connections only to it and its WebSocket, images also from
  `data:` and `blob:`. It confines reach, not code (`unsafe-eval` stays, for `app_eval`), so the page can
  reach other hosts and other apps' ports only through the broker. Service worker scripts are refused
  (403), so no worker can answer the page's requests without the CSP.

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

## Capabilities

An app reaches outside its page only through **capabilities**, each served by a **driver** in
`core/drivers/<key>/` (the recipe: [core/drivers/README.md](../core/drivers/README.md)). Types are in
`core/contracts.ts`, "Capabilities".

- **Requests** are `app.json` `capabilities` (portable, committed). A driver's `items()` turns its key
  into **grant items**, the units the user allows or denies; a malformed or never-grantable request is a
  `manifest` error and the write commits nothing.
- **Grants** are machine-local, in `<dataDir>/grants.db` (bun:sqlite), keyed by app id and `grantKey`:
  `allowed`, `denied` or no row (`pending`), with the time and whether Touch ID confirmed it. They never
  travel with an app, and deleting an app drops them. An app may use **granted ∩ requested**: dropping a
  request from `app.json` stops its use at once.
- **Sensitive items** need Touch ID or the login password before the host sends an allow: every `files`
  item, and any item switched to allowed in the Apps × Grants window. `net` and `notifications` from a
  sheet are a click. Revoking never asks. The core refuses an allow of a sensitive item without
  `touchId: true`.

The life of a grant:

1. A write commits an `app.json` whose items include some with no decision. Its result lists
   `grants: { pending, denied }`.
2. If a window shows the app (or on `grant_request`), the core emits `grant.request { id, app, items }`
   with the pending items. A newer request for the app replaces an unanswered one.
3. The host shows the grant sheet over the app's window, runs Touch ID for sensitive items the user
   allows, and answers `grant.answer { id, decisions }`. Only items of request `id` count; anything not a
   boolean, or a sensitive allow without `touchId`, leaves the item pending.
4. The core stores the decisions, emits `grants.changed` and `apps.changed`, pushes `cap.changed` to
   the app's runtimes, and resolves a waiting `grant_request` (which gives up after `GRANT_TIMEOUT_MS`,
   leaving items pending).
5. The Apps × Grants window changes items with `grant.set` (`allowed`, `denied` = revoke, `pending` =
   forget); the core does step 4, and a revoke aborts the item's streams (`cap.end`).

Decisions enter the core only from the host, on its stdin. No MCP tool and no runtime message changes a
grant, so an agent or an app can ask but never approve. Denied items are not asked again by a request.
A cancelled or failed Touch ID sends no decision: the item stays pending.

What grants protect against: app code, and agents that reach Magic only through MCP (Claude Desktop).
An agent with a shell runs as the user and could edit `grants.db` itself; release builds still take no
host behaviour (CI hooks, helper paths, the host report) from the environment and spawn the core without
`MAGIC_*`, `BUN_*` and `NODE_OPTIONS`, so relaunching Magic changes nothing. WebRTC is stripped from app
windows, since the CSP does not govern it: in the top frame by the host's preload, in every HTML document an
app port serves by its first script (`HARDEN_SCRIPT`, allowed by hash), and in frames the page creates by that
script's DOM insertion hooks. A page-level script can't close every path, so a frame can still reach
WebRTC in some cases (Q22 in `docs/open-questions.md`).
The shadow flag on a call is the page's word and only keeps honest apps' checks harmless: a shadow
runs the same code with the same grants it will have once swapped in.

The life of a call:

1. The SDK wrapper calls `__magic.caps.call(driver, method, args)`; the runtime sends `cap.call` on the
   app's WebSocket (a shadow's calls go through its parent page, flagged `shadow`). The runtime shares
   the page with app code, so it is not a trust boundary: everything below is the core's.
2. The broker finds the driver and method (`invalid` if none) and `parse`s the args (`invalid`).
3. It computes the app's allowed items for that driver (granted ∩ requested) and asks the driver to
   `cover` the call: a refusal is `refused`; no item, or one not among the allowed, is `not-granted`.
4. In a shadow, a `write` method is answered `null` without running (audited `suppressed`).
5. It runs the driver with a signal aborted on revoke or disconnect, answers `cap.result` (a stream also
   gets a `sub` and then `cap.event`s), and appends an audit entry (`ok`, `denied`, `error`,
   `suppressed`) with the driver's one-line summary. Failures also go to `app_logs` as warnings, so the
   agent sees them.

The audit log is in `grants.db`, kept `AUDIT_KEEP_DAYS`, read by the host (`audit.list`), not by agents.

| Driver | Items | Methods | Refused whatever the grants |
|---|---|---|---|
| `net` | `host[:port]`; https for remote hosts, http only for loopback and `.local` | `fetch`, `open` (default browser) | Magic's app ports and link-local or metadata addresses, checked on the resolved address, which the request is then pinned to, and on every redirect hop (at most 5, each granted as grants stand at that hop; the audit names every host contacted). No cookies; a cross-origin hop drops app headers. |
| `files` | `<access>[+watch]:<path>`; a directory covers its subtree; write access includes read | `read`, `stat`, `list`, `watch` (stream), `write` (write access) | `/`, the home directory itself, `~/Library`, Magic's apps, data and trash dirs, the Spotlight stub dir (`~/Applications/Magic Apps`), and any dir containing one of these, compared by device and inode too (firmlink aliases); anything whose `realpath` leaves the granted path, checked on every call |
| `notifications` | `notifications` | `notify` | over `NOTIFY_LIMITS` |

A `files` request with `as` is a **linked source**: the SDK loads the file (CSV, JSON, SQLite, Parquet via
hyparquet) into the page's SQLite as that table and reloads it on each watch event.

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

One toolchain, Bun, with a single `package.json` at the root. Dependencies: Preact and `@preact/signals` (the app UI stack, Q4), sql.js (SQLite in the page), hyparquet (Parquet in the page), isomorphic-git (app history), the MCP SDK and zod (the MCP server), Playwright (integration tests), happy-dom (DOM unit tests). TypeScript runs directly, without a build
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
| `host-mac.yml` | PRs that touch `host/`, or by hand | Builds the app as 0.0.1 and 0.0.2 on macOS, installs 0.0.1 with a seeded app and checks the core, launcher, an app window and its runtime, window frames across two reopens, `magic mcp` and the `.mcpb` launcher against the installed app, and the update to 0.0.2 from a local feed laid out like `latest/download`, and the grant sheet (cancel, then allow `net` and deny `notifications` through the CI hook), a refused navigation and the Touch ID helper's exit code. It prints the host's reports to the job log (artifacts can't be read from every session). The only check of the Electrobun code. |
| `pages.yml` | pushes to `main` | Builds the site and deploys it to GitHub Pages. |
| `release.yml` | a published release | Publishing a release in GitHub's UI (tag `vX.Y.Z`) builds that tag on macOS (stable channel, ad-hoc signed) and attaches `Magic.dmg` plus every updater artifact under flat names (not Electrobun's own dmg), which `latest/download` serves as the update feed. It fills the Homebrew cask (`packaging/homebrew/`) and pushes it to the tap `can3p/homebrew-magic` when the `HOMEBREW_TAP_TOKEN` secret is set and appends install steps to the release notes. No per-merge canary: the free plan's macOS minutes don't cover it (Q9). |

A release's version is its tag; the repo holds no version or changelog: the tags and releases are the record.

Repository setting these rely on: Pages source set to "GitHub Actions".
